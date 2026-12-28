import { decodeRow, encodeRow, loadDescription } from '@graphbrain/description'
import type { WriteOp } from '@graphbrain/domain'
import type { Transaction } from '@powersync/common'
import * as Y from 'yjs'
import type { LineBinding } from '../editor/binding'
import type { Actor } from './actions'
import { createStore, type Store } from './browser'
import { keepBuiltOnRefused, SignedOutError, writeChanges } from './queue'
import { addTyped, removeTyped } from './unsaved'

/** Characters of a row: 256 KiB as base64. The server takes no more. */
export const MAX_ROW = 349_528
const MAX_BYTES = 256 * 1024
/** Edits that go into one row together. Leaves room for what merging adds. */
const MERGED_BYTES = 200_000
const BATCH_MS = 500
/** An editor is done with a composition 60 ms after it ended, for example because of a click on a button. */
const SETTLE_MS = 200

const TOO_LARGE =
  'That was too large to save in one go, so it was taken back. Paste or change a smaller part at a time.'
const TOO_LARGE_AND_MORE =
  'That was too large to save in one go, so it was taken back, with what was typed after it. Paste or change a smaller part at a time.'
const NOT_KEPT = 'What was typed last could not be kept, because you could not edit this for a moment. Type it again.'
const NOT_SAVED = 'The latest text could not be saved on this device yet. Keep this open: it is tried again.'

/** The origin of everything that came from the database. */
const ROW = 'row'

export type DescriptionState = {
  /**
   * Null until it is loaded. It is another one after text was refused or taken back: give it to the
   * editor, which then starts again with it.
   */
  doc: Y.Doc | null
  /** For the person. */
  problem: string | null
}

export type OpenDescription = {
  state: Pick<Store<DescriptionState>, 'get' | 'subscribe'>
  /** For `onBinding` of DescriptionEditor, with what that is to call after it closed. */
  bind: (binding: Bound) => () => Promise<void>
  /** Saves what was typed, except while something is being composed. */
  flush: () => Promise<void>
  setCanEdit: (canEdit: boolean) => void
  /** Saves the rest. The editor may close before or after it. */
  close: () => Promise<void>
}

type Bound = Pick<LineBinding, 'receive' | 'waiting' | 'text'>

/** One Y.Doc, and the edits in it that are not saved yet. */
type Page = {
  doc: Y.Doc
  /** Rows that are in it. */
  known: Set<string>
  binding: Bound | null
  edits: Uint8Array[]
  /** For unsaved.ts, which has it while there are edits, also when they are being written. */
  typed: { flush: () => Promise<void> }
  /** It has something that is not to be sent, so nothing that builds on it may be either. */
  spoilt: boolean
  /** It was too large: shown, but never saved. */
  tooLarge: boolean
  /** Something was typed after `spoilt`, by somebody who may edit. */
  lost: boolean
  timer?: ReturnType<typeof setTimeout>
}

/**
 * A task's description, whose rows are in `task_updates`. Every half second what was typed becomes a new
 * row. With `canEdit` false nothing is written: an editor can change the document just because it
 * received something.
 */
export function openDescription(
  { db }: Pick<Actor, 'db'>,
  { taskId, membershipId, canEdit }: { taskId: string; membershipId: string; canEdit: boolean },
): OpenDescription {
  const state = createStore<DescriptionState>({ doc: null, problem: null })
  let mayEdit = canEdit
  let page: Page | null = null
  /** An editor can still have the document before. */
  const pages = new WeakMap<Y.Doc, Page>()
  let place: { org_id: string; project_id: string } | null = null
  let closed = false

  // One after the other, so that a row is never read while it is written.
  let queue: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const turn = queue.then(fn)
    queue = turn.catch(() => {})
    return turn
  }
  const failed = (error: unknown) => {
    if (error instanceof SignedOutError) return
    console.error('A description could not be read or saved:', error)
  }

  // Reading ------------------------------------------------------------------------

  async function load(problem: string | null) {
    place ??= await db.getOptional<{ org_id: string; project_id: string }>(
      'select org_id, project_id from tasks where id = ?',
      [taskId],
    )
    if (!place) return // it is not on this device yet, or no longer
    const rows = await db.getAll<{ id: string; data: string }>(
      `select id, data from task_updates where task_id = ? and id not in (select id from refused_rows)`,
      [taskId],
    )
    if (closed) return
    // A new Y.Doc has a new client id: on the server each belongs to one person, and goes on without gaps.
    const doc = loadDescription(rows.map(({ data }) => data))
    const next: Page = {
      ...{ doc, known: new Set(rows.map(({ id }) => id)), binding: null, edits: [] },
      typed: { flush: () => settled(next) },
      ...{ spoilt: false, tooLarge: false, lost: false },
    }
    pages.set(doc, next)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === ROW) return
      if (next.spoilt && mayEdit) next.lost = true
      if (!mayEdit) next.spoilt = true
      if (next.spoilt) return
      next.edits.push(update)
      addTyped(db, next.typed)
      // At once, so that the person sees what is taken back.
      if (update.length > MAX_BYTES) void inTurn(() => save(next)).catch(failed)
      else plan(next)
    })
    page = next
    state.set({ doc, problem })
  }

  /** What changed in the database, by sync, another tab, or a refusal. */
  async function refresh() {
    if (closed) return
    if (!page) return load(null)
    if (page.tooLarge || (page.spoilt && mayEdit)) return startAgain(page)
    if (await refusedIn(page, db)) return startAgain(page)
    const { known, binding, doc } = page
    const rows = await db.getAll<{ id: string; data: string }>(
      `select id, data from task_updates where task_id = ? and id not in (select id from refused_rows)
        and id not in (select value from json_each(?))`,
      [taskId, JSON.stringify([...known])],
    )
    for (const { id, data } of rows) {
      known.add(id)
      try {
        const update = decodeRow(data)
        Y.decodeUpdate(update) // one that cannot be read must not stop those it is held back with
        if (binding) binding.receive(update, ROW)
        else Y.applyUpdate(doc, update, ROW)
      } catch (error) {
        console.warn('A row of a description could not be read:', error)
      }
    }
  }

  const refusedIn = ({ known }: Page, from: Pick<Transaction, 'getOptional'>) =>
    from.getOptional<{ client_tx_id: string }>(
      `select client_tx_id from refused_rows where task_id = ? and id in (select value from json_each(?)) limit 1`,
      [taskId, JSON.stringify([...known])],
    )

  /**
   * What is typed in the old document is kept first. Its editor closes when `state` has the new one. Until
   * then nothing typed is saved, so it is tried until it works.
   */
  async function startAgain(old: Page) {
    if (page !== old) return
    if (old.binding?.waiting) return plan(old)
    await save(old)
    if (page !== old) return
    try {
      await load(old.tooLarge ? (old.lost ? TOO_LARGE_AND_MORE : TOO_LARGE) : old.lost ? NOT_KEPT : null)
    } catch (error) {
      plan(old)
      throw error
    }
  }

  // Writing ------------------------------------------------------------------------

  function plan(one: Page) {
    one.timer ??= setTimeout(() => {
      one.timer = undefined
      void inTurn(async () => {
        await save(one)
        await refresh()
      }).catch(failed)
    }, BATCH_MS)
  }

  async function save(one: Page): Promise<void> {
    if (one.edits.length === 0) return
    if (one.binding?.waiting) return plan(one)
    const edits = one.edits.splice(0)
    const tooLarge = edits.findIndex(({ length }) => length > MAX_BYTES)
    if (tooLarge >= 0) one.spoilt = true
    const fits = tooLarge < 0 ? edits : edits.slice(0, tooLarge)
    while (fits.length > 0) {
      let count = 0
      let size = 0
      while (count < fits.length && (count === 0 || size + fits[count]!.length <= MERGED_BYTES)) {
        size += fits[count]!.length
        count += 1
      }
      try {
        await write(one, encodeRow(Y.mergeUpdates(fits.slice(0, count))))
      } catch (error) {
        one.edits.unshift(...fits, ...(tooLarge < 0 ? [] : edits.slice(tooLarge)))
        if (error instanceof SignedOutError) throw error
        if (page === one) state.set({ doc: one.doc, problem: NOT_SAVED })
        plan(one)
        throw error
      }
      fits.splice(0, count)
    }
    if (one.edits.length === 0) removeTyped(db, one.typed)
    if (page !== one) return
    if (tooLarge >= 0) {
      one.tooLarge = true
      one.lost ||= edits.length > tooLarge + 1
      await startAgain(one)
    } else if (state.get().problem) state.set({ doc: one.doc, problem: null })
  }

  async function write(one: Page, data: string) {
    const id = crypto.randomUUID()
    const values = { ...place!, task_id: taskId, author_membership_id: membershipId, data }
    await writeChanges(db, async (tx) => {
      // Refused after this was typed. It builds on that, so it goes with it.
      const refused = await refusedIn(one, tx)
      if (refused) {
        const op: WriteOp = { op: 'PUT', table: 'task_updates', id, data: values }
        return keepBuiltOnRefused(tx, refused.client_tx_id, [op])
      }
      await tx.execute(
        `insert into task_updates (id, ${Object.keys(values).join(', ')}) values (?, ?, ?, ?, ?, ?)`,
        [id, ...Object.values(values)],
      )
    })
    one.known.add(id)
  }

  // --------------------------------------------------------------------------------

  /** When it fails, `state` says so, and it is tried again. */
  const flush = async (one = page) => {
    if (one) await inTurn(() => save(one)).catch(failed)
  }
  /** The same, after a composition that is just ending. */
  async function settled(one: Page) {
    const until = Date.now() + SETTLE_MS
    while (one.edits.length > 0 && one.binding?.waiting && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    await flush(one)
  }

  const hidden = () => {
    if (document.visibilityState === 'hidden') void flush()
  }
  const leaving = () => void flush()
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leaving)
  }
  const follow = () => void inTurn(refresh).catch(failed)
  const stop = db.onChange({ onChange: follow }, { tables: ['task_updates', 'refused_rows', 'tasks'] })
  follow()

  return {
    state,
    bind(binding) {
      const one = pages.get(binding.text.doc!)
      if (!one) throw new Error('This editor has the text of another description.')
      one.binding = binding
      return () => {
        if (one.binding === binding) one.binding = null
        return flush(one)
      }
    },
    flush: () => flush(),
    setCanEdit(next) {
      if (next === mayEdit) return
      mayEdit = next // what was typed before still goes
      const one = page
      if (next && one?.spoilt) void inTurn(() => startAgain(one)).catch(failed)
    },
    async close() {
      if (closed) return
      stop()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', hidden)
        window.removeEventListener('pagehide', leaving)
      }
      await flush()
      closed = true
    },
  }
}
