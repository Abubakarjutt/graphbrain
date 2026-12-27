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

/**
 * The server refuses a transaction with more operations as `invalid`, because a
 * company is locked while one is applied. The client splits larger changes.
 */
export const MAX_TRANSACTION_OPS = 500

export type WriteTransaction = { clientTxId: string; ops: WriteOp[] }

export type RejectionCode =
  | 'forbidden'
  | 'invalid'
  | 'cycle'
  | 'too_deep'
  | 'last_admin'
  | 'archived'
  | 'has_departments'
  | 'deactivated'
  | 'not_found'
  | 'unknown_field'
  | 'not_on_project'
  | 'project_archived'
  | 'last_manager'
  | 'last_status'
  | 'parent_deleted'
  | 'earlier_refused'
