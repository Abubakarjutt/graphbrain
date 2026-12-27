import { fromBase64, toBase64 } from 'lib0/buffer'

/** A row of `task_updates` holds a Yjs update as base64. */
export const encodeRow = (update: Uint8Array): string => toBase64(update)
export const decodeRow = (row: string): Uint8Array => fromBase64(row)
