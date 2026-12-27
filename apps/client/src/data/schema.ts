import { column, Schema, Table } from '@powersync/common'

const { integer, text } = column
const times = { created_at: text, updated_at: text }

/**
 * The local database. The synced tables have the columns that
 * infra/powersync/sync-streams.yaml sends.
 *
 * - created_at and updated_at are set by the server, which refuses writes that hold them.
 * - Times are ISO text. before, after and payload are JSON text.
 * - Guests get ids of departments and people whose rows they do not have.
 */
export const appSchema = new Schema({
  profiles: new Table({ email: text, full_name: text, avatar_path: text, timezone: text, ...times }),
  orgs: new Table({ name: text, slug: text, timezone: text, currency: text, ...times }),
  memberships: new Table(
    {
      org_id: text,
      user_id: text,
      role: text,
      status: text,
      title: text,
      manager_membership_id: text,
      full_name: text,
      email: text,
      avatar_path: text,
      timezone: text,
      ...times,
    },
    { indexes: { org: ['org_id'] } },
  ),
  departments: new Table(
    {
      org_id: text,
      name: text,
      parent_id: text,
      lead_membership_id: text,
      archived_at: text,
      ...times,
    },
    { indexes: { org: ['org_id'] } },
  ),
  department_members: new Table(
    { org_id: text, department_id: text, membership_id: text, ...times },
    {
      indexes: { department: ['department_id'], membership: ['membership_id'] },
      // So that a queued removal still tells who was removed from where. Not uploaded.
      trackPrevious: true,
    },
  ),
  invitations: new Table(
    {
      org_id: text,
      email: text,
      role: text,
      department_id: text,
      expires_at: text,
      accepted_at: text,
      revoked_at: text,
      ...times,
    },
    { indexes: { org: ['org_id'] } },
  ),
  audit_events: new Table(
    {
      org_id: text,
      actor_id: text,
      action: text,
      entity: text,
      entity_id: text,
      before: text,
      after: text,
      at: text,
    },
    { indexes: { org: ['org_id', 'at'] } },
  ),
  /** Files of tasks. The content is not in the database, see files.ts. */
  attachments: new Table(
    {
      org_id: text,
      project_id: text,
      task_id: text,
      uploader_membership_id: text,
      name: text,
      size: integer,
      mime_type: text,
      path: text,
      ...times,
    },
    {
      indexes: { task: ['task_id'] },
      // So that a queued removal still tells the name. Not uploaded.
      trackPrevious: true,
    },
  ),
  /** Changes the server refused. `payload` is the transaction as it was sent. */
  write_rejections: new Table({
    user_id: text,
    org_id: text,
    client_tx_id: text,
    reason_code: text,
    message: text,
    payload: text,
    dismissed_at: text,
    ...times,
  }),

  // Below: this device only, never uploaded.

  /**
   * Changes that cannot be uploaded. `reason` is `invalid` or `too_large` when the server
   * could not even record it as refused, or `incomplete` when a damaged database may have
   * lost a part of it. `payload` is as in write_rejections, and the id is the clientTxId.
   */
  unsent_changes: new Table(
    { reason: text, payload: text, created_at: text, dismissed_at: text },
    { localOnly: true },
  ),
  /**
   * Files whose content only this device has, by attachment id, with what the row needs to be
   * written again. `error` says why the content was refused, and then it waits for the person.
   */
  pending_files: new Table(
    {
      org_id: text,
      project_id: text,
      task_id: text,
      name: text,
      size: integer,
      mime_type: text,
      path: text,
      error: text,
      created_at: text,
      dismissed_at: text,
    },
    { localOnly: true },
  ),
  /** The clientTxId of a transaction that may have been sent. The id is its first ps_crud id. */
  upload_ids: new Table({ client_tx_id: text }, { localOnly: true }),
  /**
   * Has the row `signed_out` once a sign-out cleared this database. It is never used again.
   * `sign_in` is the Account.signIn that ended, or null for an account without one.
   */
  device_state: new Table({ at: text, sign_in: text }, { localOnly: true }),
})

export type AppDatabase = (typeof appSchema)['types']
