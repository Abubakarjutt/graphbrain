import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const css = read('./tokens.css')

type Theme = Record<string, string>
function theme(source: string, selector: string): Theme {
  const block = source.slice(source.indexOf(selector)).split('{')[1]!.split('}')[0]!
  return Object.fromEntries(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
  )
}
const themes = { light: theme(css, ':root'), dark: theme(css, "[data-theme='dark']") }

/** Relative luminance (WCAG) of an opaque oklch() colour, clipped to sRGB. */
function luminance(value: string | undefined): number {
  const m = value?.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)
  if (!m) throw new Error(`Not an opaque oklch colour: ${value}`)
  const [L, C, h] = [Number(m[1]), Number(m[2]), (Number(m[3]) * Math.PI) / 180]
  const [a, b] = [C! * Math.cos(h!), C! * Math.sin(h!)]
  const l = (L! + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const n = (L! - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L! - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clip = (x: number) => Math.min(1, Math.max(0, x))
  return (
    0.2126 * clip(4.0767416621 * l - 3.3077115913 * n + 0.2309699292 * s) +
    0.7152 * clip(-1.2684380046 * l + 2.6097574011 * n - 0.3413193965 * s) +
    0.0722 * clip(-0.0041960863 * l - 0.7034186147 * n + 1.707614701 * s)
  )
}

function contrast(theme: Theme, one: string, other: string) {
  const [a, b] = [luminance(theme[one]), luminance(theme[other])]
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

const surfaces = ['bg', 'side', 'raised', 'hover', 'active', 'selected']
const TEXT: [string, string][] = [
  ...['text', 'text-2', 'text-3', 'link'].flatMap((t) => surfaces.map((s): [string, string] => [t, s])),
  ...['bg', 'side', 'raised', 'active', 'danger-bg'].map((s): [string, string] => ['danger', s]),
  ['text', 'warn-bg'],
  ['text', 'danger-bg'],
  ['on-primary', 'primary'],
  ['on-primary', 'primary-hover'],
  ['on-danger', 'danger'],
  ['tip', 'tip-bg'],
  // A mention, and text that is no longer in the description (stage 2a).
  ['link', 'mention'],
  ['text', 'gone'],
  ['link', 'gone'],
  ...[1, 2, 3, 4].map((n): [string, string] => [`av${n}`, `av${n}-bg`]),
]
// The colours a person can give a project, a status or a label.
const GIVEN = ['stone', 'amber', 'brick', 'rose', 'plum', 'sky', 'teal', 'sage'].map((c) => `c-${c}`)
// Borders of fields, focus rings and status marks.
const MARKS = ['focus', 'ok', 'warn', 'line-strong', ...GIVEN].flatMap((t) =>
  [...surfaces, 'warn-bg'].map((s): [string, string] => [t, s]),
)

it('measures contrast the way WCAG defines it', () => {
  const t = { black: 'oklch(0 0 0)', white: 'oklch(1 0 0)', red: 'oklch(0.62796 0.25768 29.234)' }
  expect(contrast(t, 'black', 'white')).toBeCloseTo(21, 1)
  expect(contrast(t, 'red', 'white')).toBeCloseTo(4.0, 1)
})

for (const [name, tokens] of Object.entries(themes)) {
  it.each(TEXT)(`${name}: %s text on %s has 4.5:1`, (text, surface) => {
    expect(contrast(tokens, text, surface)).toBeGreaterThanOrEqual(4.5)
  })
  it.each(MARKS)(`${name}: a %s mark on %s has 3:1`, (mark, surface) => {
    expect(contrast(tokens, mark, surface)).toBeGreaterThanOrEqual(3)
  })
}

it('defines the same tokens in both themes', () => {
  expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort())
})

it('keeps the colours the user approved', () => {
  const mockups = '../../../docs/superpowers/mockups'
  const first = read(`${mockups}/stage-1-people.html`)
  // The stage 2a mockup starts with a copy of stage 1: only what it says is new counts.
  const second = read(`${mockups}/stage-2a-projects.html`).split('New in stage 2a')[1]!
  const approved = {
    light: { ...theme(first, ':root'), ...theme(second, ':root') },
    dark: { ...theme(first, '[data-theme=dark]'), ...theme(second, "[data-theme='dark']") },
  }
  const compact = (t: Theme) => JSON.stringify(t).replace(/, /g, ',')
  expect(compact(themes.light)).toBe(compact(approved.light))
  expect(compact(themes.dark)).toBe(compact(approved.dark))
})
