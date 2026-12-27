import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'

/** A web or mail address. One without a scheme, as people type it, becomes https. Null for anything else. */
export function linkTarget(typed: string): string | null {
  // eslint-disable-next-line no-control-regex -- browsers ignore these in "java\nscript:"
  const address = typed.replace(/[\u0000-\u0020]/g, '')
  if (/^(https?:\/\/|mailto:)./i.test(address)) return address
  if (/^[^/:@]+@[^/:@]+\.[^/:@]+$/.test(address)) return `mailto:${address}`
  return /^[^/:@]+\.[^/:@]+(:\d+)?([/?#].*)?$/.test(address) ? `https://${address}` : null
}

/** In a new window. What is stored can come from a changed app, so it is checked again. */
export function openLink(stored: string) {
  const target = linkTarget(stored)
  if (target) window.open(target, '_blank', 'noopener,noreferrer')
}

/** A click opens a link for readers; for editors it puts the cursor there, and Ctrl or Command opens. */
export const LinkClicks = Extension.create({
  name: 'linkClicks',
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        handleDOMEvents: {
          click(view, event) {
            const link = event.target instanceof Element ? event.target.closest('a') : null
            if (!link) return false
            event.preventDefault() // the browser would open it too, unchecked
            if (view.editable && !event.metaKey && !event.ctrlKey) return false
            openLink(link.getAttribute('href') ?? '')
            return true
          },
        },
      },
    }),
  ],
})
