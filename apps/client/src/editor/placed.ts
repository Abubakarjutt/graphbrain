import type { Node } from '@tiptap/pm/model'

/** What a node inside a line shows. */
export const shown = (node: Node): string =>
  node.isText ? node.text! : node.type.name === 'mention' ? `@${node.attrs.label}` : '[...]'

/** A line's text with its mentions, and where in the line each of these characters begins and ends. */
export function placed(line: Node) {
  let text = ''
  const from: number[] = []
  const to: number[] = []
  line.forEach((node, offset) => {
    const part = shown(node)
    for (let i = 0; i < part.length; i++) {
      from.push(node.isText ? offset + i : offset)
      to.push(node.isText ? offset + i + 1 : offset + 1)
    }
    text += part
  })
  return { text, from, to }
}
