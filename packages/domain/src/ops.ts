/**
 * The client sends this as the x-client-schema header, and the server refuses
 * anything below its minimum.
 */
export const CLIENT_SCHEMA = 1

export type WriteOp = {
  op: 'PUT' | 'PATCH' | 'DELETE'
  table: string
  id: string
  data?: Record<string, unknown>
}

export type WriteTransaction = { clientTxId: string; ops: WriteOp[] }

export type RejectionCode =
  | 'forbidden'
  | 'invalid'
  | 'cycle'
  | 'too_deep'
  | 'last_admin'
  | 'archived'
  | 'not_found'
  | 'unknown_field'
