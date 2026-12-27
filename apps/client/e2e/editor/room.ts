import { expect, test, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test'
import type { App, SeedLine, StartOptions } from './harness/main'

export type { SeedLine }

// Every person has a page of their own. Rows are carried between them here, when a test says so.

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export const count = (text: string, word: string) => text.split(word).length - 1
export const L = (kind: NonNullable<SeedLine['kind']>, ...texts: string[]): SeedLine[] =>
  texts.map((text) => ({ kind, text }))
export const PLAIN = L('text', 'alpha bravo charlie delta', 'echo foxtrot golf hotel', 'india juliet')
export const TASKS = L('check', 'milk', 'eggs', 'bread')
export const UNDO = 'ControlOrMeta+z'
export const REDO = 'ControlOrMeta+Shift+z'

type Methods = { [K in keyof App as App[K] extends (...args: never[]) => unknown ? K : never]: App[K] }
type Method = keyof Methods
type Args<K extends Method> = Methods[K] extends (...args: infer A) => unknown ? A : never
type Result<K extends Method> = Methods[K] extends (...args: never[]) => infer R ? R : never

export class Someone {
  /** How many of the room's rows this person has. */
  seen = 0
  cdp: CDPSession | undefined
  constructor(
    readonly name: string,
    readonly page: Page,
  ) {}
  key = (key: string) => this.page.keyboard.press(key)
  type = (text: string) => this.page.keyboard.type(text)
  /** Text that comes in one piece, as from an input method. */
  insert = (text: string) => this.page.keyboard.insertText(text)
  do<R, A = undefined>(f: (arg: A) => R, arg?: A): Promise<Awaited<R>> {
    return this.page.evaluate(f as (arg: unknown) => R, arg) as Promise<Awaited<R>>
  }
  call<K extends Method>(name: K, ...args: Args<K>): Promise<Result<K>> {
    return this.page.evaluate(([n, a]) => (ed[n] as (...args: unknown[]) => unknown)(...a), [
      name,
      args,
    ] as const) as Promise<Result<K>>
  }
  texts = () => this.call('texts')
  shape = () => this.call('shape')
  /** Chromium only: what an input method shows before the person has chosen. */
  async compose(text: string) {
    await this.cdp!.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    await sleep(15)
  }
  /** Ends it. */
  async composed(text: string) {
    await this.cdp!.send('Input.insertText', { text })
    await sleep(150)
  }
}

export type RoomOptions = Omit<StartOptions, 'rows' | 'id'> & { people?: number; ids?: number[] }

export class Room {
  people: Someone[] = []
  rows: string[] = []
  crash: string | undefined
  private constructor(readonly context: BrowserContext) {}

  static async open(
    browser: Browser,
    seed: SeedLine[] | null = PLAIN,
    { people = 2, ids, ...options }: RoomOptions = {},
  ) {
    const room = new Room(await browser.newContext())
    for (let i = 0; i < people; i++) {
      const page = await room.context.newPage()
      page.on('pageerror', (e) => (room.crash ??= e.stack))
      await page.goto('/')
      const person = new Someone('ABC'[i]!, page)
      await person.do((o) => start(o), { ...options, rows: room.rows, id: ids?.[i] })
      await page.waitForFunction(() => document.querySelector('.ProseMirror'))
      if (i === 0 && seed) {
        await person.do((lines) => void ed.seed(lines), seed)
        await person.do(() => ed.binding.undoer.clear())
        room.rows.push((await person.call('take'))!)
      }
      person.seen = room.rows.length
      if (browser.browserType().name() === 'chromium') person.cdp = await room.context.newCDPSession(page)
      room.people.push(person)
    }
    return room
  }
  get a() {
    return this.people[0]!
  }
  get b() {
    return this.people[1]!
  }
  /** One person sends and gets everything. */
  async sync(person: Someone) {
    const row = await person.call('take')
    const theirs = this.rows.slice(person.seen)
    if (row) this.rows.push(row)
    person.seen = this.rows.length
    if (theirs.length) await person.do((rows) => rows.forEach((row) => ed.receive(row)), theirs)
  }
  /** B does something and A gets it, whatever A is in the middle of. */
  async fromB(f: Remote, words: string[] | null = null) {
    await this.b.do(f, words ?? [])
    await this.sync(this.b)
    await this.sync(this.a)
  }
  /** Everybody gets everything. Then what is wrong: all must have the same, and each page must show what Yjs has. */
  async problems(): Promise<string[]> {
    for (const { page } of this.people) await page.waitForFunction(() => !ed.binding.waiting)
    for (let i = 0; i < 3; i++) for (const person of this.people) await this.sync(person)
    const bad: string[] = []
    const docs: string[] = []
    for (const person of this.people) {
      bad.push(...(await person.call('problems')).map((problem) => `${person.name}: ${problem}`))
      docs.push(await person.call('json'))
    }
    if (docs.some((doc) => doc !== docs[0])) bad.push(`the copies differ: ${docs.join('\n')}`)
    if (this.crash) bad.push(`exception: ${this.crash}`)
    return bad
  }
  async settle() {
    expect(await this.problems()).toEqual([])
  }
  close() {
    return this.context.close()
  }
}

/** Compares, with a name for what is compared. */
export const is = (what: string, got: unknown, want: unknown) => expect(got, what).toEqual(want)

/** A test in a room of two, which must agree in the end. */
export function inRoom(
  name: string,
  seed: SeedLine[] | null,
  run: (room: Room) => Promise<unknown>,
  { only, ...options }: RoomOptions & { only?: 'chromium' } = {},
) {
  test(name, async ({ browser, browserName }) => {
    test.skip(Boolean(only && only !== browserName), 'Playwright has no way to drive an input method here')
    const room = await Room.open(browser, seed, options)
    await run(room)
    await room.settle()
    await room.close()
  })
}
/** The same, with A's keys, and then the lines that everybody must have. */
export function keys(
  name: string,
  seed: SeedLine[] | null,
  run: (a: Someone, room: Room) => Promise<unknown>,
  want: string[] | null = null,
  options?: RoomOptions & { only?: 'chromium' },
) {
  const all = async (room: Room) => {
    await run(room.a, room)
    await sleep(30) // the list of people, and undo, come a moment later
    await room.settle()
    if (want) is('lines', await room.a.shape(), want)
  }
  inRoom(name, seed, all, options)
}

/** For fromB: types behind a word. */
export const type = (word: string, text: string): [f: Remote, words: string[]] => [
  ([w, t]) => {
    ed.caret(w!)
    ed.editor.commands.insertContent({ type: 'text', text: t! })
  },
  [word, text],
]
/** What somebody else does in their page. */
export type Remote = (words: string[]) => unknown
