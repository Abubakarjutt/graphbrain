// Two people delete the same word unseen and both undo: Yjs alone, without an editor or our binding.
import * as Y from 'yjs'
for (const [first, second] of [[1, 2], [2, 1]]) for (const seen of [true, false]) for (const embed of [false, true]) {
  const docs = [new Y.Doc(), new Y.Doc()]
  docs[0].clientID = first; docs[1].clientID = second
  const swap = () => { const u = docs.map((d) => Y.encodeStateAsUpdate(d)); Y.applyUpdate(docs[0], u[1], 'row'); Y.applyUpdate(docs[1], u[0], 'row') }
  const text = (d) => d.getText('t').toString()
  docs[0].getText('t').insert(0, 'alpha charlie delta'); if (embed) docs[0].getText('t').insertEmbed(19, new Y.Map()); swap()
  const undo = docs.map((d) => new Y.UndoManager(d.getText('t'), { trackedOrigins: new Set(['me']) }))
  docs.forEach((d) => d.transact(() => d.getText('t').delete(6, 7), 'me')); swap()
  const steps = [text(docs[0])]
  undo[0].undo(); steps.push(text(docs[0])); if (seen) swap()
  undo[1].undo(); steps.push(text(docs[1])); swap(); steps.push(docs.map(text).join(' = '))
  console.log({ first, seen, embed }, steps)
}
// The same on flat lines with the binding and the undo that Tiptap ships.
const { FlatClient, sleep } = await import('./client.mjs')
const { PLAIN } = await import('./scenarios.mjs')
const seed = new FlatClient('seed'); await sleep(5); seed.seed(PLAIN); seed.flush()
const [a, b] = ['A', 'B'].map((n) => new FlatClient(n, { rows: seed.rows })); await sleep(5)
const share = () => { a.flush(); b.flush(); for (const [x, y] of [[a, b], [b, a]]) for (const row of x.rows.splice(0)) y.receive(row) }
a.remove('charlie'); b.remove('charlie'); share(); await sleep(5)
a.editor.commands.undo(); share(); await sleep(5); b.editor.commands.undo(); share(); await sleep(5)
console.log('flat lines, Tiptap\'s binding:', a.text().split('\n')[0], '|', b.text().split('\n')[0])
process.exit()
