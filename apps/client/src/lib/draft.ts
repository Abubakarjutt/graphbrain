import { useEffect, useRef, useState } from 'react'
import type { Outcome } from '../data/actions'

type Errors<T> = { [K in keyof T]?: string }
type State<T> = { key: string; before: T; now: T; errors: Errors<T> }

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * The fields of an edit form. It starts from `initial()` when `key` appears and is dropped
 * when that changes, so rows that sync meanwhile do not change what somebody is typing.
 */
export function useDraft<T extends object>(key: string | null, initial: () => T) {
  const [state, setState] = useState<State<T> | null>(null)
  let current = state
  if ((state?.key ?? null) !== key) {
    const start = key === null ? null : initial()
    current = key === null || !start ? null : { key, before: start, now: start, errors: {} }
    setState(current)
  }
  const saving = useRef(false)
  const failed = current !== null && Object.values(current.errors).some(Boolean)
  const errors = current?.errors
  useEffect(() => {
    if (failed) document.querySelector<HTMLElement>('.ui-panel [aria-invalid="true"]')?.focus()
  }, [failed, errors])

  return {
    draft: current?.now ?? null,
    errors: (current?.errors ?? {}) as Errors<T>,
    set<K extends keyof T>(field: K, value: T[K]) {
      setState(
        (old) =>
          old && { ...old, now: { ...old.now, [field]: value }, errors: { ...old.errors, [field]: undefined } },
      )
    },
    /**
     * Each changed field on its own, so that one that is refused does not hold back the others.
     * Null when something is wrong, which the fields then show. Else how many changed.
     */
    async save(steps: {
      [K in keyof T]?: (value: T[K], before: T[K]) => Promise<Outcome>
    }): Promise<number | null> {
      if (!current || saving.current) return null
      saving.current = true
      try {
        const { now } = current
        const before = { ...current.before }
        const errors: Errors<T> = {}
        let changed = 0
        for (const field of Object.keys(steps) as (keyof T)[]) {
          if (same(now[field], before[field])) continue
          const outcome = await steps[field]!(now[field], before[field])
          if (outcome.ok) {
            before[field] = now[field]
            if (outcome.changed) changed += 1
          } else errors[field] = outcome.message
        }
        const wrong = Object.keys(errors).length > 0
        if (wrong) setState((old) => old && old.key === key ? { ...old, before, errors } : old)
        return wrong ? null : changed
      } finally {
        saving.current = false
      }
    },
  }
}

/** After a form of a panel opens or closes, focus is not left nowhere. */
export function useEditFocus(editing: boolean, first: () => HTMLElement | null, after: () => HTMLElement | null) {
  const latest = useRef({ first, after })
  const was = useRef(editing)
  useEffect(() => {
    latest.current = { first, after }
  })
  useEffect(() => {
    if (was.current === editing) return
    was.current = editing
    if (editing) latest.current.first()?.focus()
    else if (document.activeElement === document.body) latest.current.after()?.focus()
  }, [editing])
}

export const savedText = (changed: number, offline: boolean) =>
  changed === 0 ? 'Nothing changed' : offline ? 'Saved on this device' : 'Saved'
