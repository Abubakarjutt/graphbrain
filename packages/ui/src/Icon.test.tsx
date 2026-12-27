import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Icon, type IconName } from './Icon'

const mockup = readFileSync(
  new URL('../../../docs/superpowers/mockups/stage-2a-projects.html', import.meta.url),
  'utf8',
)

/** What a mockup symbol draws, written the way React writes it. */
const approved = (name: string) =>
  mockup
    .match(new RegExp(`<symbol id="i-${name}"[^>]*>(.*?)</symbol>`))?.[1]
    ?.replace(/<(\w+)([^>]*?)\s*\/>/g, '<$1$2></$1>')

const drawn = (name: IconName) =>
  renderToStaticMarkup(<Icon name={name} />).replace(/^<svg[^>]*>|<\/svg>$/g, '')

const NEW: IconName[] = [
  'board', 'list', 'inbox', 'mine', 'cal', 'talk', 'clip', 'more',
  'bell', 'clock', 'wide', 'narrow', 'bin', 'at', 'send', 'person',
]

it.each(NEW)('draws %s as the approved mockup does', (name) => {
  expect(drawn(name)).toBe(approved(name))
})
