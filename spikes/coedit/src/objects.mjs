// The objects that can stand in the text, each one character long, and who is mentioned. No editor here,
// so the server can use it too.
//   { l: id }          the end of a line (binding.mjs)
//   { m: id, n: name } a mention: the membership, and the name as it was shown when it was made
//   anything else      from a newer app: it is shown as [...] and never changed
import * as Y from 'yjs'

export const isLineEnd = (value) => typeof value?.l === 'string'
export const isMention = (value) => !isLineEnd(value) && typeof value?.m === 'string'
export const mentionText = (value) => `@${typeof value.n === 'string' ? value.n : value.m}`

/** What a node inside a line shows. */
export const shown = (node) => (node.isText ? node.text : node.type.name === 'mention' ? `@${node.attrs.label}` : '[...]')
/** A line's text with its mentions, and where each of these characters begins and ends in the line. */
export function placed(line) {
  let text = ''
  const [from, to] = [[], []]
  line.forEach((node, offset) => {
    const part = shown(node)
    for (let i = 0; i < part.length; i++) { from.push(node.isText ? offset + i : offset); to.push(node.isText ? offset + i + 1 : offset + 1) }
    text += part
  })
  return { text, from, to }
}

/** Everybody mentioned in the text now, each once, in the order of the text. */
export function mentionsOf(ytext) {
  const ids = new Set()
  for (const { insert } of ytext.toDelta()) if (isMention(insert)) ids.add(insert.m)
  return [...ids]
}

/**
 * Everybody a row brings into the text, from the row alone. A mention taken out again in the same row does
 * not count; one that undo brought back does. The server adds these to the people the task already has,
 * and never takes one away. So somebody is new once, however often the mention is deleted and brought back.
 */
export function mentionsIn(update) {
  const { structs, ds } = Y.decodeUpdate(update)
  const deleted = ({ client, clock }) => ds.clients.get(client)?.some((range) => range.clock <= clock && clock < range.clock + range.len)
  return [...new Set(structs.filter((s) => s.content instanceof Y.ContentEmbed && isMention(s.content.embed) && !deleted(s.id)).map((s) => s.content.embed.m))]
}
