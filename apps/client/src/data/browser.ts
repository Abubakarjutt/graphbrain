/** Safari, and every browser on iPhones and iPads. */
export const isWebKit = () => navigator.vendor?.startsWith('Apple') ?? false

export const isFirefox = () => navigator.userAgent.includes('Firefox/')

/** Runs `fn` while no other tab of this app holds the lock of that name. */
export type Lock = <T>(name: string, fn: () => Promise<T>) => Promise<T>

export const browserLock: Lock = async (name, fn) => navigator.locks.request(`graphbrain-${name}`, fn)

/** A value that components can follow with useSyncExternalStore. */
export function createStore<T>(value: T) {
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

export type Store<T> = ReturnType<typeof createStore<T>>
