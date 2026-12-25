import { memoryStorage } from './backend'

// Node has a localStorage of its own that is undefined without a file, and hides jsdom's.
if (typeof window !== 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: memoryStorage() })
}
