// @vitest-environment jsdom
import * as Y from 'yjs'
import { expect, it } from 'vitest'
import { asSeen, deviceRow, encodeRow, everTyped, historyRow, lostText } from '@graphbrain/description'
import { count, Person } from '../../test/editor/person'
import { scenarios, type Scenario } from '../../test/editor/scenarios'

// People edit at the same time without seeing each other. Everybody must end up with the same, whatever
// order the rows arrive in, with nothing lost or doubled.

function* orders<T>(items: T[]): Generator<T[]> {
  if (items.length < 2) return yield items
  for (let i = 0; i < items.length; i++)
    for (const rest of orders([...items.slice(0, i), ...items.slice(i + 1)])) yield [items[i]!, ...rest]
}

async function meet({ seed, edits }: Scenario) {
  const writer = await Person.open('seed')
  writer.seed(seed)
  writer.flush()
  const start = writer.rows
  writer.close()
  const people = await Promise.all(Object.keys(edits).map((name) => Person.open(name, { rows: start })))
  for (const person of people)
    for (const edit of edits[person.name]!) {
      edit(person)
      person.flush()
    }
  return { start, people, own: new Map(people.map((person) => [person, [...person.rows]])) }
}

it.each(scenarios)('$name', async (scenario) => {
  const { start, people, own } = await meet(scenario)
  for (const c of people) expect(own.get(c), `rows of ${c.name}`).toHaveLength(scenario.edits[c.name]!.length)

  // The editors that made the edits, still open. Nobody writes because of what arrives.
  for (const c of people) for (const o of people) if (o !== c) own.get(o)!.forEach((row) => c.receive(row))
  const [first] = people as [Person]
  const want = first.json()
  for (const c of people) {
    c.flush()
    expect(c.rows).toEqual(own.get(c))
    expect(c.json()).toBe(want)
    expect(Y.encodeStateVector(c.doc)).toEqual(Y.encodeStateVector(first.doc))
    expect(c.problems()).toEqual([])
  }

  const text = first.text()
  for (const word of scenario.once) expect(count(text, word), `${word} in ${first.shape()}`).toBe(1)
  for (const word of scenario.never ?? []) expect(text).not.toContain(word)
  const { together, beside, attrs = {}, oneOf = {} } = scenario
  if (together)
    expect(
      text.split('\n').some((line) => together.every((w) => line.includes(w))),
      `${together} in ${text}`,
    ).toBe(true)
  if (beside) expect(text).toContain(beside)
  for (const [word, some] of Object.entries(attrs)) expect(first.attrs(word)).toMatchObject(some)
  for (const [word, some] of Object.entries(oneOf))
    for (const [key, values] of Object.entries(some)) expect(values).toContain(first.attrs(word)[key as 'kind'])

  // Each person opens it again and gets the others' rows in every order. Then somebody new gets all of
  // them in every order, so also a row before the ones it builds on.
  const look = async (base: string[], arriving: string[]) => {
    const reader = await Person.open('reader', { rows: base })
    for (const row of arriving) reader.receive(row)
    reader.flush()
    expect({ json: reader.json(), wrote: reader.rows, problems: reader.problems() }).toEqual({
      json: want,
      wrote: [],
      problems: [],
    })
    expect(reader.doc.store.pendingStructs ?? reader.doc.store.pendingDs).toBeNull()
    reader.close()
  }
  for (const c of people)
    for (const order of orders(people.filter((o) => o !== c).flatMap((o) => own.get(o)!)))
      await look([...start, ...own.get(c)!], order)
  const all = [...start, ...people.flatMap((c) => own.get(c)!)]
  for (const order of orders(all.slice(0, 5))) await look([], [...order, ...all.slice(5)])

  // Compacted, with one person's rows arriving late.
  expect(lostText(all)).toEqual([])
  for (const late of people) {
    const others = all.filter((row) => !own.get(late)!.includes(row))
    for (const compact of [deviceRow, historyRow]) await look([compact(others)], own.get(late)!)
  }

  // History has every word typed, and what each person saw when they wrote.
  const history = historyRow(all)
  const typed = everTyped([history]).join('\n')
  for (const word of [...scenario.once, ...(scenario.never ?? [])]) expect(typed).toContain(word)
  for (const { snapshot, json } of people.flatMap((c) => c.views)) {
    const seen = await Person.open('seen', { rows: [encodeRow(Y.encodeStateAsUpdate(asSeen(history, snapshot)))] })
    expect(seen.json()).toBe(json)
    seen.close()
  }
  people.forEach((c) => c.close())
})
