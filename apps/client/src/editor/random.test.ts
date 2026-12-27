// @vitest-environment jsdom
import { asSeen, encodeRow, everTyped, lostText, type LineKind } from '@graphbrain/description'
import { expect, it } from 'vitest'
import * as Y from 'yjs'
import { Group } from '../../test/editor/group'
import { count, Person, tick, type SeedLine } from '../../test/editor/person'
import { randomFrom } from '../../test/editor/random'

// Random edits by people who sync now and then. A few runs here; `npm run test:random` makes many.
// To repeat one: EDITOR_SEED=17 npx vitest run src/editor/random.test.ts

const RUNS = Number(process.env.EDITOR_RUNS ?? 25)
const SEED = Number(process.env.EDITOR_SEED ?? 0)
const seeds = SEED ? [SEED] : Array.from({ length: RUNS }, (_, i) => i + 1)
const LIST_KINDS: LineKind[] = ['text', 'heading', 'bullet', 'check']

/** Words that share no letters, so that each can be followed. */
function wordMaker() {
  let n = 0
  return () => {
    const sign = String.fromCodePoint(0x4e00 + n++)
    return `${sign}${n}${sign}`
  }
}
const inOrder = (text: string, words: string[]) => {
  const places = words.filter((word) => text.includes(word)).map((word) => text.indexOf(word))
  return places.every((place, i) => !i || place > places[i - 1]!)
}

/** Mostly deletions, undo and redo, on little text, so that they meet. What each person does is followed on their own screen. */
async function undoing(seed: number, people: number): Promise<string[]> {
  const { next, int, of } = randomFrom(seed)
  const word = wordMaker()
  const start = Array.from({ length: 12 }, word)
  const lines: SeedLine[] = [0, 4, 8].map((from) => {
    const words = start.slice(from, from + 4).map((w, i) => (i === 1 ? `@${w}` : w))
    return { kind: of(LIST_KINDS), text: words.join(' ') }
  })
  const names = ['A', 'B', 'C', 'D'].slice(0, people)
  const g = await Group.open(lines, names, () => 1 + int(1e9))
  const typedBy = new Map(start.map((w) => [w, 'seed']))
  /** What each person last did with a word on their own screen. */
  const did = new Map<string, Map<string, 'removed' | 'restored'>>()
  const everRemoved = new Map(names.map((name) => [name, new Set<string>()]))
  const together: string[][] = [] // typed in one go
  const mentioned: string[] = []
  const bad: string[] = []
  const wordsOf = (c: Person) => new Set([...typedBy.keys()].filter((w) => c.has(w)))
  const newWord = (name: string) => {
    const w = word()
    typedBy.set(w, name)
    return w
  }

  const edits: Record<string, (c: Person, w: string, here: string[]) => void> = {
    type(c, w) {
      const words = [newWord(c.name), newWord(c.name)]
      together.push(words)
      c.typeAfter(w, ` ${words.join(' ')}`)
    },
    mention(c, w) {
      const name = newWord(c.name)
      mentioned.push(name)
      c.mention(w, name)
    },
    remove(c, _, here) {
      const text = c.text()
      const order = here.sort((a, b) => text.indexOf(a) - text.indexOf(b))
      const from = int(order.length)
      c.remove(order[from]!, order[Math.min(order.length - 1, from + int(5))])
    },
    enter: (c, w) => c.enter(w),
    join: (c, w) => void (c.line(w).pos > 0 && c.join(w)),
    kind: (c, w) => c.setAttrs(w, { kind: of(LIST_KINDS) }),
    bold: (c, w) => void c.select(w).toggleBold(),
  }
  const bag = ['remove', 'remove', 'remove', 'undo', 'undo', 'undo', 'redo', 'redo']
  bag.push('type', 'enter', 'join', 'kind', 'bold', 'mention', 'mention')

  for (let i = 0; i < 50; i++) {
    const name = of(names)
    const c = g.at(name)
    const before = wordsOf(c)
    const kind = of(bag)
    if (kind === 'undo' || kind === 'redo') await c[kind]()
    else {
      if (next() < 0.7) c.newStep()
      if (before.size) edits[kind]!(c, of([...before]), [...before])
    }
    const after = wordsOf(c)
    const gone = [...before].filter((w) => !after.has(w))
    const came = [...after].filter((w) => !before.has(w))
    const note = (w: string, what: 'removed' | 'restored') => {
      if (!did.has(w)) did.set(w, new Map())
      did.get(w)!.set(name, what)
    }
    gone.forEach((w) => note(w, 'removed'))
    came.forEach((w) => note(w, 'restored'))
    const own = everRemoved.get(name)!
    const others = (words: string[]) => words.filter((w) => !own.has(w))
    const wrong = {
      'undo removed what somebody else typed':
        kind === 'undo' ? others(gone).filter((w) => typedBy.get(w) !== name) : [],
      'redo removed what this person had not': kind === 'redo' ? others(gone) : [],
      'brought back what this person had not removed': kind === 'undo' || kind === 'redo' ? others(came) : [],
      'is there twice': [...after].filter((w) => count(c.text(), w) > 1),
    }
    for (const [what, words] of Object.entries(wrong))
      if (words.length) bad.push(`step ${i}, ${name} ${kind}: ${what}: ${words}`)
    gone.forEach((w) => own.add(w))

    if (next() < 0.25) {
      g.send(c)
      if (next() < 0.8) g.receive(c)
    }
    if (next() < 0.04) g.compact()
    if (next() < 0.03) await g.reload(name)
  }

  const shuffled = (rows: string[]) => {
    const out = [...rows]
    for (let i = out.length - 1; i > 0; i--) {
      const j = int(i + 1)
      ;[out[i], out[j]] = [out[j]!, out[i]!]
    }
    return out
  }
  bad.push(...(await g.problems(shuffled)))
  const text = g.people[0]!.text()
  for (const w of typedBy.keys()) {
    if (count(text, w) > 1) bad.push(`twice: ${w}`)
    if (!text.includes(w) && ![...(did.get(w)?.values() ?? [])].includes('removed')) bad.push(`lost: ${w}`)
  }
  for (const words of [start, ...together]) if (!inOrder(text, words)) bad.push(`in the wrong order: ${words}`)
  // Whoever is in the text was told once, also if the mention was deleted and brought back.
  const told = (w: string) => count(g.told.join(), `id-${w}`)
  for (const w of mentioned)
    if (told(w) > 1 || (!told(w) && text.includes(w))) bad.push(`${w} was told ${told(w)} times`)
  for (const w of start) if (told(w)) bad.push(`told, but mentioned from the start: ${w}`)
  g.compact()
  const history = everTyped([g.history!]).join('\n')
  for (const w of typedBy.keys()) if (!history.includes(w)) bad.push(`not in history: ${w}`)
  g.close()
  return bad
}

/** Three people, every kind of edit but undo. History must have all that was typed and all that was seen. */
async function remembering(seed: number): Promise<string[]> {
  const { next, int, of } = randomFrom(seed)
  const word = wordMaker()
  const start = Array.from({ length: 9 }, word)
  const lines = [start.slice(0, 6), start.slice(6)].map((words) => ({ text: words.join(' ') }))
  const g = await Group.open(lines, ['A', 'B', 'C'], () => 1 + int(1e9))
  const people = [...g.people]
  const typed = new Set(start)
  const removed = new Set<string>()
  const lost: string[] = []
  const compact = () => {
    lost.push(...lostText([...(g.history ? [g.history] : []), ...g.server]).map(({ text }) => text))
    g.compact()
  }
  const newWord = () => {
    const w = word()
    typed.add(w)
    return w
  }
  const edits: ((c: Person, w: string) => void)[] = [
    (c, w) => c.typeAfter(w, ` ${newWord()}`),
    (c, w) => c.typeAfter(w, ` ${newWord()}`),
    (c, w) => c.typeAfter(w, ` ${newWord()}`),
    (c, w) => c.mention(w, newWord()),
    (c, w) => c.mention(w, newWord()),
    (c, w) => {
      removed.add(w)
      c.remove(w)
    },
    (c, w) => c.enter(w),
    (c, w) => void (c.line(w).pos > 0 && c.join(w)),
    (c, w) => c.indent(w),
    (c, w) => c.setAttrs(w, { kind: of(LIST_KINDS) }),
    (c, w) => void c.select(w).toggleBold(),
  ]
  for (let i = 0; i < 60; i++) {
    const c = of(people)
    const here = [...typed].filter((w) => c.has(w))
    if (here.length) of(edits)(c, of(here))
    if (next() < 0.5) c.flush()
    if (next() < 0.15) {
      const other = of(people)
      g.send(other)
      g.receive(other)
    }
    if (next() < 0.05) compact()
  }
  const bad = await g.problems()
  compact()
  const text = people[0]!.text()
  for (const w of typed) {
    if (count(text, w) > 1) bad.push(`twice: ${w}`)
    if (!text.includes(w) && !removed.has(w)) bad.push(`lost: ${w}`)
    if (removed.has(w) && text.includes(w)) bad.push(`came back: ${w}`)
  }
  if (lost.length) bad.push(`reported as lost: ${lost}`)
  const history = everTyped([g.history!]).join('\n')
  for (const w of typed) if (!history.includes(w)) bad.push(`not in history: ${w}`)
  for (const { snapshot, json } of people.flatMap((c) => c.views)) {
    const seen = await Person.open('seen', { rows: [encodeRow(Y.encodeStateAsUpdate(asSeen(g.history!, snapshot)))] })
    if (seen.json() !== json) bad.push(`what somebody saw cannot be rebuilt: ${json}`)
    seen.close()
  }
  g.close()
  return bad
}

async function allSeeds(run: (seed: number) => Promise<string[]>) {
  const wrong: Record<number, string[]> = {}
  for (const seed of seeds) {
    const bad = await run(seed)
    if (bad.length) wrong[seed] = bad.slice(0, 5)
    await tick()
  }
  expect(wrong).toEqual({})
}
const TIMEOUT = 30_000 + seeds.length * 2_000

it.each([2, 3, 4])(
  `${seeds.length} runs with undo and redo by %i people`,
  (people) => allSeeds((seed) => undoing(seed, people)),
  TIMEOUT,
)
it(`${seeds.length} runs of three people, and history`, () => allSeeds(remembering), TIMEOUT)
