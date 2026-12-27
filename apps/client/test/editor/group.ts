import { deviceRow, historyRow, Incoming, loadDescription, mentionsIn } from '@graphbrain/description'
import { newlyMentioned } from '@graphbrain/domain'
import { Person, type SeedLine } from './person'

/** People with a document each, and the server between them. */
export class Group {
  /** The rows that devices get. */
  server: string[] = []
  /** The row with deleted text that stays on the server. */
  history: string | undefined
  /** `description_mentions` of the task, and whom that notified. Whoever is mentioned is on the project. */
  mentions: string[] = []
  told: string[] = []
  people: Person[] = []
  /** Rows the real server would not have taken. */
  refused: string[] = []
  #incoming = new Incoming([])
  /** Which rows each person has, and how many of their own they sent. */
  #got = new Map<Person, Set<string>>()
  #sent = new Map<Person, number>()
  #deviceRow: string | undefined
  #newId: () => number | undefined

  private constructor(newId: () => number | undefined) {
    this.#newId = newId
  }
  static async open(lines: SeedLine[], names: string[], newId: () => number | undefined = () => undefined) {
    const group = new Group(newId)
    const seed = await Person.open('seed', { id: newId() })
    seed.seed(lines)
    seed.flush()
    group.server = [...seed.rows]
    seed.close()
    group.#incoming = new Incoming(group.server.map((data) => ({ data, author: 'seed' })))
    group.mentions = group.server.flatMap(mentionsIn)
    for (const name of names) await group.add(name)
    return group
  }
  async add(name: string) {
    const person = await Person.open(name, { rows: this.server, id: this.#newId() })
    this.people.push(person)
    this.#got.set(person, new Set(this.server))
    this.#sent.set(person, 0)
  }
  at(name: string): Person {
    return this.people.find((person) => person.name === name)!
  }
  /** Closes the page and opens it again from the rows on the server. */
  async reload(name: string) {
    const person = this.at(name)
    this.send(person)
    this.people.splice(this.people.indexOf(person), 1)
    person.close()
    await this.add(name)
  }
  send(person: Person) {
    person.flush()
    for (const row of person.rows.slice(this.#sent.get(person))) {
      this.server.push(row)
      const fit = this.#incoming.take(row, person.name)
      if (fit !== 'fits' && fit !== 'known') this.refused.push(`${fit}, from ${person.name}`)
      this.#got.get(person)!.add(row)
      const mentioned = mentionsIn(row)
      const fresh = newlyMentioned(this.mentions, mentioned, mentioned)
      this.mentions.push(...fresh)
      this.told.push(...fresh)
    }
    this.#sent.set(person, person.rows.length)
  }
  receive(person: Person) {
    const got = this.#got.get(person)!
    for (const row of this.server) {
      if (got.has(row)) continue
      got.add(row)
      person.receive(row)
    }
  }
  /** These people, or all, send and get everything. */
  sync(...names: string[]) {
    const who = names.length ? names.map((name) => this.at(name)) : this.people
    for (let i = 0; i < 3; i++)
      for (const person of who) {
        this.send(person)
        this.receive(person)
      }
  }
  /** As the server does: one row without deleted text for the devices, and history with it. */
  compact() {
    const fresh = this.server.filter((row) => row !== this.#deviceRow)
    this.history = historyRow([...(this.history ? [this.history] : []), ...fresh])
    this.#deviceRow = deviceRow(this.server)
    this.server = [this.#deviceRow]
    this.#incoming = new Incoming([{ data: this.#deviceRow, author: null }])
  }
  async undo(...names: string[]) {
    for (const name of names) await this.at(name).undo()
  }
  async redo(...names: string[]) {
    for (const name of names) await this.at(name).redo()
  }

  /**
   * Whether all have the same in the end, also somebody who opens it now, or gets the rows one by one in
   * another order; and whether nobody writes because of what arrives.
   */
  async problems(shuffle = (rows: string[]) => [...rows].reverse()): Promise<string[]> {
    this.sync()
    const want = this.people[0]!.json()
    const bad = this.refused.map((row) => `the server refuses a row: ${row}`)
    const look = (who: Person, how: string) => {
      bad.push(...who.problems().map((problem) => `${how}: ${problem}`))
      if (who.json() !== want) bad.push(`${how} differs: ${who.shape()} / ${this.people[0]!.shape()}`)
    }
    for (const person of this.people) look(person, person.name)
    const reader = async (how: string, rows: string[], arriving: string[]) => {
      const person = await Person.open('reader', { rows })
      for (const row of arriving) person.receive(row)
      look(person, how)
      person.flush()
      if (person.rows.length) bad.push(`${how} wrote something`)
      person.close()
    }
    for (const rows of [this.server, shuffle(this.server)]) {
      await reader('somebody who opens it', rows, [])
      await reader('a new reader', [], rows)
    }
    await reader('somebody who opens it compacted', [deviceRow(this.server)], [])
    if (loadDescription(this.server).store.pendingStructs) bad.push('rows wait for others')
    return bad
  }
  close() {
    for (const person of this.people) person.close()
  }
}
