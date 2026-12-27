import { expect, test, type Browser } from '@playwright/test'
import { randomFrom } from '../../test/editor/random'
import { count, Room, type SeedLine, type Someone } from './room'

const RUNS = Number(process.env.EDITOR_RUNS ?? 4)
const SEED = Number(process.env.EDITOR_SEED ?? 1)
const STEPS = 60
const KINDS = ['heading', 'bullet', 'number', 'check', 'code'] as const
const FIRST = 0x4e00

/**
 * Three people, real keys, rows carried at random moments, also in the middle of a composition. Every
 * character typed is another one (Chinese, so none is a key), which makes it possible to follow each: lost is
 * one that is gone although nobody's edit removed it on their own screen.
 */
async function run(browser: Browser, seed: number, withUndo: boolean) {
  const { next, int, of } = randomFrom(seed)
  let char = FIRST
  const fresh = (n: number) => Array.from({ length: n }, () => String.fromCharCode(char++)).join('')

  const start = Array.from({ length: 5 }, (): SeedLine => ({
    kind: of(['text', 'bullet', 'check', 'code'] as const),
    text: fresh(6),
  }))
  const room = await Room.open(browser, start, { people: 3, ids: [1, 2, 3].map(() => 1 + int(1e9)) })
  for (const p of room.people) await p.do(() => void (ed.people.length = 0))

  const removed = new Set<string>()
  /** Who ever brought a character back with undo or redo. */
  const restored = new Map<string, Set<string>>()
  const log: string[] = []
  const bad: string[] = []
  /** How often each character is there. */
  const chars = async (p: Someone) => {
    const all = new Map<string, number>()
    for (const c of (await p.texts()).join('')) all.set(c, (all.get(c) ?? 0) + 1)
    return all
  }
  const place = (p: Someone) => p.do((x) => ed.pick(1 + Math.floor(x * (ed.editor.state.doc.content.size - 1))), next())
  const select = async (p: Someone) => {
    await place(p)
    await p.do(
      (n) => {
        const { doc, selection } = ed.editor.state
        ed.pick(selection.from, Math.min(selection.from + n, doc.content.size - 1))
      },
      1 + int(12),
    )
  }
  const addPerson = (p: Someone, id: string, name: string) =>
    p.do(([id, name]) => void ed.people.push({ id: id!, name: name! }), [id, name])
  const noPeople = (p: Someone) => p.do(() => void (ed.people.length = 0))

  const actions: Record<string, [weight: number, (p: Someone) => Promise<unknown>]> = {
    type: [
      8,
      async (p) => {
        await place(p)
        await p.insert(fresh(1))
        await p.insert(fresh(1 + int(3)))
      },
    ],
    caret: [3, place],
    backspace: [
      3,
      async (p) => {
        await place(p)
        await p.key(of(['Backspace', 'Delete']))
      },
    ],
    enter: [
      3,
      async (p) => {
        await place(p)
        await p.key('Enter')
        if (next() < 0.5) await p.insert(fresh(2))
      },
    ],
    range: [
      3,
      async (p) => {
        await select(p)
        if (next() < 0.5) await p.key('Backspace')
        else await p.insert(fresh(2))
      },
    ],
    bold: [
      1,
      async (p) => {
        await select(p)
        await p.key('ControlOrMeta+b')
      },
    ],
    kind: [
      2,
      async (p) => {
        await select(p)
        await p.do((kind) => void ed.editor.commands.toggleKind(kind), of(KINDS))
      },
    ],
    tab: [
      1,
      async (p) => {
        await place(p)
        await p.key('Tab')
      },
    ],
    shiftTab: [
      1,
      async (p) => {
        await place(p)
        await p.key('Shift+Tab')
      },
    ],
    tick: [
      1,
      async (p) => {
        const boxes = p.page.locator('input[type=checkbox]')
        const n = await boxes.count()
        if (n) await boxes.nth(int(n)).click()
      },
    ],
    paste: [
      2,
      async (p) => {
        await place(p)
        const [x, y, z, w] = [fresh(2), fresh(1), fresh(1), fresh(1)]
        if (next() < 0.5) await addPerson(p, `id-${w}`, w)
        const mention = `<span data-type="mention" data-id="id-${w}">@${w}</span>`
        await p.call(
          'paste',
          next() < 0.5
            ? { 'text/plain': `${x}\n${y}${z}${w}` }
            : {
                'text/html': `<ul><li>${x}</li><li><b>${y}</b>${z}</li></ul><p>${mention}</p>`,
                'text/plain': `${x}\n${y}${z}\n${w}`,
              },
        )
        await noPeople(p)
      },
    ],
    // The character is only in the name, not in what is typed to find it: two people can choose from the same
    // "@q", and then it would rightly be there twice. The person can be chosen in this step only.
    mention: [
      3,
      async (p) => {
        await place(p)
        const name = fresh(1)
        await addPerson(p, `id-${name}`, `q${name}`)
        await p.insert(next() < 0.7 ? ' @' : '@')
        if (next() < 0.5) await p.insert('q')
        await p.do(() => new Promise((done) => setTimeout(done)))
        if (next() < 0.3) await room.sync(p) // the list is open and somebody else's edits arrive
        if (await p.call('list')) await p.key('Enter')
        else await p.insert(name) // no list in code, or inside a word
        await noPeople(p)
      },
    ],
    undo: [
      withUndo ? 2 : 0,
      async (p) => {
        await p.key('ControlOrMeta+z')
        await p.do(() => 0)
      },
    ],
    redo: [
      withUndo ? 1 : 0,
      async (p) => {
        await p.key('ControlOrMeta+Shift+z')
        await p.do(() => 0)
      },
    ],
    compose: [
      browser.browserType().name() === 'chromium' ? 2 : 0,
      async (p) => {
        await place(p)
        const final = fresh(2)
        for (const text of ['n', 'ni', 'nihao']) {
          await p.cdp!.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
          if (next() < 0.5) {
            const other = of(room.people)
            if (other !== p) await room.sync(other)
            await room.sync(p)
          }
        }
        await p.cdp!.send('Input.insertText', { text: final })
      },
    ],
    arrows: [
      2,
      async (p) => {
        for (let i = 0; i < 3; i++)
          await p.key(of(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Shift+ArrowRight', 'Shift+ArrowDown']))
      },
    ],
  }
  const bag = Object.entries(actions).flatMap(([name, [weight]]) => Array<string>(weight).fill(name))

  for (let step = 0; step < STEPS; step++) {
    const p = of(room.people)
    const name = of(bag)
    const before = await chars(p)
    const first = char
    log.push(`${p.name} ${name}`)
    await actions[name]![1](p)
    const after = await chars(p)
    const missing = Array.from({ length: char - first }, (_, i) => String.fromCharCode(first + i)).filter(
      (c) => !after.has(c),
    )
    if (missing.length) bad.push(`step ${step}, ${name}: typed but not there: ${missing.join('')}`)
    // While composing, rows wait, so what is gone here was removed by this person.
    for (const c of before.keys()) if (!after.has(c)) removed.add(c)
    if (name === 'undo' || name === 'redo') {
      for (const [c, n] of after)
        if (n > (before.get(c) ?? 0)) restored.set(c, (restored.get(c) ?? new Set()).add(p.name))
    }
    if (name === 'compose') await p.page.waitForFunction(() => !ed.binding.waiting)
    if (next() < 0.2) await room.sync(of(room.people))
  }

  bad.push(...(await room.problems()))
  const text = (await room.a.texts()).join('')
  const all = [...text].filter((c) => c >= '\u4e00' && c <= '\u9fff')
  const now = new Set(all)
  const typed = Array.from({ length: char - FIRST }, (_, i) => String.fromCharCode(FIRST + i))
  const report = (what: string, found: string[]) => found.length && bad.push(`${what}: ${found.join('')}`)
  report(
    'lost',
    typed.filter((c) => !now.has(c) && !removed.has(c)),
  )
  report(
    'came back',
    [...removed].filter((c) => now.has(c) && !restored.has(c)),
  )
  report(
    'twice',
    [...now].filter((c) => count(all.join(''), c) > 1),
  )
  // Text of an input method that was replaced must not stay.
  report('left over', [...text.replace(/[\u4e00-\u9fff\s@q]/g, '')])
  await room.close()
  return bad.length ? [`seed ${seed}`, ...bad, `last steps: ${log.slice(-6).join(', ')}`] : []
}

for (const withUndo of [false, true])
  for (let seed = SEED; seed < SEED + RUNS; seed++)
    test(`random edits by three people${withUndo ? ', with undo and redo' : ''}: seed ${seed}`, async ({ browser }) => {
      expect(await run(browser, seed, withUndo)).toEqual([])
    })
