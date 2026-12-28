import { LINE } from '@graphbrain/description'
import { lineText, partText, type Part, type WrittenLine } from '../../editor/written'

const escape = (text: string) => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`)

function html(part: Part) {
  const text = escape(partText(part))
  if ('mention' in part) {
    return `<span data-type="mention" data-id="${escape(part.mention)}" data-label="${escape(part.name)}">${text}</span>`
  }
  let out = part.code ? `<code>${text}</code>` : text
  if (part.italic) out = `<em>${out}</em>`
  if (part.bold) out = `<strong>${out}</strong>`
  return part.href ? `<a href="${escape(part.href)}">${out}</a>` : out
}

/** As the editor copies its own lines, so that pasting them back gives the same lines. See editor/paste.ts. */
export const linesAsHtml = (lines: readonly WrittenLine[]) =>
  lines
    .map(({ parts, ...attrs }, i) => {
      const data = Object.entries({ ...LINE, ...attrs }).map(([key, value]) => ` data-${key}="${value}"`)
      return `<p data-line=""${data.join('')}${i ? '' : ' data-pm-slice="0 0 []"'}>${parts.map(html).join('')}</p>`
    })
    .join('')

/** With its formatting where the browser can. False when copying is not allowed. */
export async function copyLines(lines: readonly WrittenLine[]): Promise<boolean> {
  const text = lines.map(lineText).join('\n')
  try {
    if (typeof ClipboardItem === 'undefined') await navigator.clipboard.writeText(text)
    else {
      const of = (type: string, content: string) => ({ [type]: new Blob([content], { type }) })
      await navigator.clipboard.write([
        new ClipboardItem({ ...of('text/html', linesAsHtml(lines)), ...of('text/plain', text) }),
      ])
    }
    return true
  } catch {
    return copyPlain(text)
  }
}

export const copyPlain = (text: string): Promise<boolean> =>
  navigator.clipboard?.writeText(text).then(
    () => true,
    () => false,
  ) ?? Promise.resolve(false)
