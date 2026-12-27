# Stage 2a Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Projects, tasks, comments, files, notifications and co-edited task descriptions with version history, offline, on web and Mac.

**Architecture:** As stage 1: the client reads local SQLite synced by PowerSync; writes queue to `POST /sync/transactions`, where one handler per table checks permission; RLS is the second line. Everything below a project carries `project_id`, so access and sync are decided by project alone. Rules that must hold however a row changes (numbers, unassigning, history, notifications) are database triggers.

**Tech Stack:** as stage 1, plus Yjs, Tiptap 3 (with our own Yjs binding, not its collaboration extension) and @dnd-kit.

**Spec:** `docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md`. Read it and this plan's task together. Proof results: `docs/superpowers/notes/stage-2a-proofs.md`.

**Revised 2026-12-27** after the proofs and Tasks 1 to 5. Tasks 12a and 12b are new; the other numbers are unchanged. Order: 6 to 12, 12a, 12b, 13 to 19.

**Needs the user's answer:** who sees a task's history, and whether admins can purge it (Task 12b); whether a guest can be a project manager (Tasks 7, 15); one `unassigned` notification per task or per removed person (Task 5); no line dragging (Task 17). Until then, build what the spec says, except the history routes, which wait.

## Global Constraints

- Tests run only against the test stack (`npm run stack:start -w @graphbrain/server`, ports 553xx). Never `supabase db reset`, `stop --no-backup`, `link` or `db push`; never touch the main local database or any remote project.
- The old app (`src/`, `electron/`) is not changed. Nothing is pushed or merged.
- The repository is public: no secrets, no personal data.
- Every permission is checked in the write API **and** the sync streams, and repeated in RLS.
- A click never waits on the network. Controls a person may not use are disabled and say why.
- WCAG 2.1 AA, full keyboard use, visible focus. Every shortcut has a visible control.
- Priorities: `none, low, medium, high, urgent`. Status categories: `not_started, in_progress, finished`. Default statuses: To do, In progress, In review, Done.
- Subtasks one level deep. Bin 30 days. Notifications and history synced for 90 days. Unread email after 30 minutes. Files up to 50 MB.
- `CLIENT_SCHEMA` becomes 2.
- New migrations are `supabase/migrations/20261227*.sql`; do not edit applied ones. 000001 to 000003 are Task 5's, 000004 is Task 6 (access rules), 000005 Task 12 (files), 000006 Task 12b (history). Apply them in that order.
- Yjs is pinned to an exact version, the same on client and server. The binding uses its internals, so an upgrade must pass the tests of Task 12a first.
- Everything that loads description rows calls `keepFormatting` before the first row, loads them in one step (`Y.mergeUpdates`, one `applyUpdate`), and applies the one-copy rule. Search, export and anything else may read the compacted row instead, but only once no newer rows exist.
- TDD: write the test, see it fail, implement, see it pass, commit. Workspace lint and typecheck stay clean.

## Review Focus

1. Description text typed offline, then refused (task reassigned): recoverable, and gone from the shared document; later queued rows of that description refused too (Tasks 9, 13).
2. A person removed from a project: its rows and files leave the device; nothing queued for it is applied (Tasks 6, 13).
3. Two devices reorder the same column or type in one description offline: nothing lost or duplicated, order stable, also after undo (Tasks 4, 12a, 13).
4. A task created offline has no number yet: every screen and search works (Tasks 16, 17).
5. No manager left, a status deleted while in use, a project archived with changes queued: nothing stuck (Tasks 7, 8, 13).
6. Deleted description text: never on a device through the compacted row, findable for 90 days, gone afterwards, also in a description nobody edits any more (Task 12b).

## File Structure

- `packages/domain/src/`: `projects.ts` (who may do what), `tasks.ts` (statuses, priorities, keys), `position.ts`, `mentions.ts`.
- `packages/description/src/` (new, no DOM, used by client and server): `copies.ts`, `lines.ts`, `history.ts`. `apps/client/src/editor/`: `binding.ts` and the Tiptap schema and keys.
- `apps/server/src/write/handlers/`: one file per new table. `apps/server/src/routes/projects.ts` (online-only). `apps/server/src/jobs/`: `compactUpdates.ts`, `ageHistory.ts`, `emailUnread.ts`, `emptyBin.ts`, `ageProjects.ts`.
- `apps/client/src/data/`: `projects.ts`, `tasks.ts`, `comments.ts`, `files.ts`, `onDemand.ts`, `description.ts`.
- `apps/client/src/routes/`: `Projects.tsx`, `Project.tsx`, `ProjectSettings.tsx`, `ProjectBin.tsx`, `MyTasks.tsx`, `Inbox.tsx`. `apps/client/src/components/task/`: the panel and its parts.

---

### Task 1: Proof, co-edited rich text (gate)

**Files:** Create `spikes/coedit/` (deleted in Task 19), `docs/superpowers/notes/stage-2a-proofs.md`.

- [x] Two and then three headless Tiptap editors with `Collaboration` over separate `Y.Doc`s, each update batched every 500 ms into base64 rows.
- [x] Offline edits: overlapping deletions, formatting across another's insertion, list and checkbox changes. Exchange rows in every order. Expected: identical documents, no duplicated text.
- [x] Compaction: merge the rows with `Y.mergeUpdates` while one client holds unsent edits, then deliver them. Expected: they apply; nothing is lost or doubled.
- [x] Refusal: drop one client's rows and rebuild its document from the server rows. Expected: its text is gone from the document, and can be extracted as plain text from the dropped rows applied to a copy.
- [x] Through PowerSync on the test stack with two accounts. Record results and row sizes. **Stop and report if any case fails.** Commit.

**Result:** failed with Tiptap's collaboration (c3bc520), then followed up:

- [x] **1b** (561ac33): flat lines still fail; one `Y.Text` passes; history finds every typed word.
- [x] **1c** (8be0682): our own binding passes in headless Chromium and WebKit, except when two people undo the same deletion.
- [x] **1d** (a817f9f): that case is fixed.
- [ ] **1e**: @mentions in the binding. Running. Everything marked "pending 1e" below waits for it.

### Task 2: Proof, sync scale and on-demand projects (gate)

**Files:** Create `spikes/scale/`; add to the notes.

- [x] A throwaway schema and streams on the test stack: 300 people, 200 projects, 20,000 tasks; one person in 50 projects, one admin in none.
- [x] Measure buckets per user and first sync for the member (limit 1,000 and 30 s).
- [x] A stream with `auto_subscribe: false` and a `project_id` subscription parameter, filtered by a server-side query (member projects, or admin's company). Expected: the admin receives the project asked for; an outsider asking for it receives nothing; unsubscribing with a 7-day TTL keeps it offline.
- [x] A stream query that joins membership and unarchived projects. Expected: archiving removes the rows.
- [x] Record the stream YAML that works; Task 6 uses it. **Stop and report if the limits or the isolation fail.** Restore the test stack's streams. Commit.

**Result:** passed (75b9bc0). The streams are in `spikes/scale/stream.yaml`.

### Task 3: Proof, system alerts (gate)

**Files:** Create `spikes/alerts/`; add to the notes. Modify nothing shipped.

- [x] A page calling the web `Notification` API: Playwright Chromium, Firefox, WebKit, and the packaged unsigned Mac app with `notifications` allowed in `apps/desktop`'s permission handler in a test build.
- [ ] Record what appears, what a click does, and what cannot be automated (list it "to check by hand"). **Stop and report if the Mac app cannot show one.** Commit.

**Result:** not closed (bc930c6). With `'notifications'` in `ALLOWED` macOS asks the person, but nobody has answered, so no alert has been seen. Electron and Chromium report success even while macOS blocks the alert. Firefox did not start in Playwright; Safari was not run.

- [ ] The user follows "To check by hand" in proof 3 of the notes. Needed before Task 18.

### Task 4: Shared rules

**Files:** Create `packages/domain/src/{projects.ts,tasks.ts,position.ts,mentions.ts}` with tests; modify `ops.ts`, `permissions.ts`, `index.ts`.

**Produces:**

```ts
type ProjectRole = 'manager' | 'member'
type Actor = { orgRole: Role; canManageProjects: boolean; projectRole: ProjectRole | null; membershipId: string }
canCreateProject(a: Pick<Actor,'orgRole'|'canManageProjects'>): boolean   // admin, or the permission; never guest
canSeeProject(a: Actor): boolean          // admin, or any projectRole
canManageProject(a: Actor): boolean       // admin, or projectRole 'manager' with the permission
canDeleteProject(a: Actor): boolean       // admin
canDeleteComment(a: Actor, authorId: string): boolean
canAttachFile(a: Actor): boolean
canRemoveAttachment(a: Actor, uploaderId: string): boolean
type TaskFacts = { assigneeId: string|null; createdById: string; parentAssigneeId: string|null; isSubtask: boolean; touched: boolean }
type TaskRights = { editAll: boolean; editText: boolean; assign: boolean; pickUp: boolean; addSubtask: boolean; delete: boolean }
taskRights(a: Actor, t: TaskFacts): TaskRights
canCreateTask(a: Actor, t: { assigneeId: string|null; parent: { assigneeId: string|null } | null }): boolean
positionBetween(before: string|null, after: string|null): string   // compares with plain < ; callers sort by (position, id)
positionSchema    // what the server accepts as a position
projectKeySchema  // ^[A-Z][A-Z0-9]{1,5}$
suggestKey(name: string): string
// mentionsOf: moved to Task 12a, pending 1e
PRIORITIES, STATUS_CATEGORIES, DEFAULT_STATUSES
// RejectionCode gains: 'not_on_project' | 'project_archived' | 'last_manager' | 'last_status'
```

Rules (spec section 4): a manager or admin gets every right except `pickUp` when assigned and `addSubtask` on a subtask. A member: `editAll` if they are the assignee, or the parent's assignee for a subtask; `editText` if `editAll`, or they created it and it is unassigned; `assign` only for a subtask of their task; `pickUp` if unassigned; `addSubtask` if not a subtask and assigned to them; `delete` if they created it, it is not `touched`, and it is unassigned or theirs. A person not on the project has none.

**Result:** done (2097e2a, 931ae88), without `mentions.ts`.

- [x] A table test with every cell of the spec's table and every member bullet, including: a manager role without the permission acts as a member; a guest member equals a member; `canCreateTask` allows a member only `null` or self, except any assignee under a parent assigned to them, and no subtask under others' tasks.
- [x] `positionBetween`: 1,000 inserts at the front, end and one gap stay strictly ordered; `positionBetween(x, x)` returns something greater than `x`.
- [x] Fail, implement, pass, commit.

### Task 5: Database tables and triggers

**Files:** Create `supabase/migrations/20261227000001_stage2a_schema.sql`, `…02_stage2a_triggers.sql`, `…03_stage2a_fixes.sql`; `apps/server/test/projects.schema.test.ts`.

Tables (every one has `id uuid primary key`, `org_id`, and company-consistent foreign keys including `org_id`; below a project also `project_id`, with foreign keys including it):

| Table | Columns |
|---|---|
| `projects` | name, key, colour, archived_at, created_by_membership_id, next_number (server only), created_at, updated_at |
| `project_members` | project_id, membership_id, role; unique(project, membership) |
| `project_statuses` | project_id, name, category, colour, position |
| `project_labels` | project_id, name, colour |
| `tasks` | project_id, parent_id, number, title, status_id, priority, due_date date, assignee_membership_id, position, created_by_membership_id, description_mentions jsonb, completed_at, deleted_at |
| `task_labels` | project_id, task_id, label_id; unique(task, label) |
| `task_updates` | project_id, task_id, data text (base64), author_membership_id, created_at |
| `comments` | project_id, task_id, author_membership_id, body text, mentions jsonb, edited_at, deleted_at |
| `attachments` | project_id, task_id, uploader_membership_id, name, size bigint, mime_type, path |
| `task_events` | project_id, task_id, actor_membership_id, field, old_value, new_value, at, synced |
| `notifications` | user_id, type, project_id, task_id, comment_id, actor_membership_id, created_at, read_at, emailed_at, synced |
| `project_people` | project_id + the membership columns of `department_people`, kept by triggers |

`memberships.can_manage_projects boolean not null default false`; `profiles.email_notifications boolean not null default true`.

Triggers (SECURITY DEFINER, `search_path = ''`):
- A taken project key gets a digit appended (2, 3 …). `tasks.number` comes from `next_number` on insert and never changes.
- A parent must be a top-level task of the same project. Creator and author columns never change. `completed_at` follows the status category.
- Deleting (setting `deleted_at`) a task does the same to its subtasks. Restoring brings back those that went with it. No live subtask under a parent in the bin.
- A finished task that is reopened lets go of an assignee who has left, and the managers are told.
- `task_events` for title, status, priority, due date, assignee, labels, deleted; description edits at most one event per person per hour.
- Removing a project member, or deactivating a membership: unassign their unfinished tasks and subtasks.
- `notifications` per spec section 9, never to the actor; `comment` to assignee, creator and earlier commenters, one per person, `mention` winning over `comment`; `description_mentions` notifies ids newly added; only people who can see the project; `unassigned` to managers who hold the permission, one per task (open question); `no_manager` to admins when a deactivation or a lost permission leaves a project without one.
- Audit triggers for `projects` and `project_members`.
- RLS enabled and all access revoked (policies come in Task 6). Add the tables to the publication.

- [x] Tests insert as owner with `auth.uid()` set, one per trigger rule above, including: two projects with key `WEB` become `WEB` and `WEB2`; finished tasks keep their assignee on removal; nobody is notified of their own change.
- [x] Fail, implement, pass, commit (ffcfa3e).
- [ ] Review fixes in 000003.

### Task 6: Access rules and sync streams

**Files:** Create `supabase/migrations/20261227000004_stage2a_rls.sql`; modify `infra/powersync/sync-streams.yaml`, `apps/server/test/{rls,streams}.test.ts`; create `apps/server/test/projects.matrix.test.ts`.

- Helpers: `private.my_project_ids()`, `private.my_managed_project_ids()` (admin: all company projects; manager with permission: theirs). A new project with no members is visible to and manageable by its creator, so that one transaction can create it.
- Grant and stream what Task 5 left closed: `memberships.can_manage_projects`, and every table in the `notStreamed` list of `streams.test.ts`. `project_people` reaches devices only as `memberships`.
- BEFORE triggers run before RLS checks. A direct grant on an author or creator column needs a policy that it is the caller.
- RLS and column grants mirror Task 4. Clients never write `number`, `next_number`, `task_events`, `project_people`; on `notifications` only `read_at`.
- Reword the header of `sync-streams.yaml`: `project_open` and `task_history` do use a client value, but only inside a query that starts from the active membership of the signed-in user.
- Streams (take over `spikes/scale/stream.yaml`): **project** (my unarchived projects: statuses, labels, tasks, task_labels, task_updates, comments, attachments, task_events where `synced`); **project list** (my projects and their members; admins: all of the company's); **on demand** `project_open(project_id)` (the project stream's tables for one readable project, also archived) and `task_history(task_id)`; **guest people** from `project_people`; **mine** (notifications where `synced`). Add `can_manage_projects` to membership rows and `email_notifications` to own profile.

- [ ] For every table: an outsider, a removed member, a deactivated member and another company receive nothing through streams and RLS, including by asking `project_open` for a foreign id. A guest receives only their projects and those people. `streams.test.ts` still compares streams with RLS.
- [ ] Fail, implement, pass, commit.

### Task 7: Write API, projects

**Files:** Create handlers `projects.ts`, `projectMembers.ts`, `projectStatuses.ts`, `projectLabels.ts`; modify `apply.ts`, `handler.ts`, `profiles.ts`; test `apps/server/test/projects.write.test.ts`.

**Produces** in `handler.ts`:

```ts
// Throws not_found when the person cannot see the project, project_archived when it is archived and `archivedOk` is not set.
projectAccess(ctx, projectId, opts?: { archivedOk?: boolean }): Promise<{ orgId: string; actor: Actor; archived: boolean }>
// WriteContext gains: defer(key: string, check: () => Promise<void>): void   // runs once after all ops, inside the savepoint
```

- `projectAccess` also refuses a deactivated person. `position` must pass `positionSchema`, here and in Task 8. A status needs a colour, which `DEFAULT_STATUSES` does not have: Task 13 chooses them.
- A project must end a transaction with a manager (`last_manager`) and with a not-started and a finished status (`last_status`); checked with `defer`.
- Managers and members must be active people of the company; a manager must hold the permission or be an admin (`forbidden`).
- Deleting a status in use is refused (`invalid`): the client moves its tasks in the same transaction first.
- `projects` DELETE is always `forbidden` (online route). Add the new codes' messages.

- [ ] Tests: create a project with members and statuses in one transaction offline-style; a person without the permission is refused; each rule above; editing anything in an archived project is refused except unarchiving; every cell of the management rows of the spec table.
- [ ] Fail, implement, pass, commit.

### Task 8: Write API, tasks

**Files:** Create handlers `tasks.ts`, `taskLabels.ts`; test `apps/server/test/tasks.write.test.ts`; extend `projects.matrix.test.ts`.

- Uses `canCreateTask` and `taskRights`; `touched` is read as owner (comments, files or subtasks by someone else). A PATCH is allowed only if every changed field is allowed.
- Assignee must be on the project and active (`not_on_project`, `deactivated`). Pick-up is a PATCH of assignee to self while unassigned; if someone else took it first, `forbidden`.
- DELETE means the bin (sets `deleted_at`); restore is a PATCH of `deleted_at` to null by a manager. Editing a task in the bin is `not_found`. Restoring a subtask whose parent is in the bin is refused with a reason (the trigger only says `invalid`).
- `canCreateTask` cannot see the depth of the parent: check here that it is not a subtask itself.
- Status and labels must belong to the task's project.

- [ ] Tests: each member bullet allowed and its near miss refused; two people picking up one task; assign to a removed person; status deleted meanwhile; change to a binned task.
- [ ] Fail, implement, pass, commit.

### Task 9: Write API, comments and descriptions

**Files:** Create handlers `comments.ts`, `taskUpdates.ts`, `notifications.ts`; add `yjs` to the server; tests `comments.write.test.ts`, `descriptions.test.ts`.

- Comments: any project member adds; own edit and delete; managers delete any. `mentions` must be ids of project people, others are dropped. Deleting sets `deleted_at` and empties `body`.
- `task_updates`: PUT only, needs `editText`; `data` must be base64 that `Y.applyUpdate` accepts, at most 256 KiB (the trigger of 000003 checks the size again).
- After a refused row, later rows of the same description that build on it are refused too, also when they arrive in another request. Otherwise Yjs keeps them waiting for ever and nobody sees their text.
- `description_mentions`: filled in by the server from the rows (`mentionsIn`), with active people on the project, and only ever added to: a mention notifies each person once per description.
- `notifications`: PATCH `read_at` on one's own.
- Compaction is in Task 12b.

- [x] Tests: each rule; an update from someone who just lost the task is refused and recorded; a row that builds on a refused one is refused, and somebody else's next row is not.
- [x] Fail, implement, pass, commit.

### Task 10: Online-only actions

**Files:** Create `apps/server/src/routes/projects.ts`, `jobs/emptyBin.ts`, `jobs/ageProjects.ts`, `storage.ts`; modify `app.ts`, `env.ts`, `index.ts`, `.env.example`; test `projects.routes.test.ts`.

- `PATCH /orgs/:orgId/members/:id/manage-projects` `{ allowed: boolean }`, admins only, 204.
- `DELETE /orgs/:orgId/projects/:id` `{ confirmName: string }`, admins only; 400 `name_mismatch` otherwise. Reads `attachments.path`, removes the rows, then the stored files: deleting rows leaves the files, and the paths go with them.
- `emptyBin`: daily, tasks binned over 30 days, with their files (paths read first, as above). `ageProjects`: daily, `synced = false` for events and notifications over 90 days.
- `storage.ts`: `removeFiles(paths: string[]): Promise<void>` with a new `SUPABASE_SECRET_KEY` setting (server only, never logged).

- [ ] Fail, implement, pass, commit.

### Task 11: Email for unread items

**Files:** Create `jobs/emailUnread.ts`; modify `mail.ts`, `index.ts`; test `emailUnread.test.ts`.

- `SendMail` takes `{ to, subject, text }`; `invitationMessage` still builds invitations.
- Every 5 minutes: unread, unemailed notifications older than 30 minutes, one mail per person with `email_notifications` on and still able to see the project; task titles and web links, no comment text; titles stripped of control characters like company names are. Set `emailed_at` only after a send succeeds.

- [ ] Tests with a fake mailer: timing, grouping, switched off, lost access, a failing send retried, two companies in one mail are kept apart.
- [ ] Fail, implement, pass, commit.

### Task 12: Files

**Files:** Create `supabase/migrations/20261227000005_stage2a_files.sql`, handler `attachments.ts`, `apps/client/src/data/files.ts` with tests; server test `files.test.ts`; check the test stack's `config.toml` allows 50 MiB.

- Private bucket `task-files`, 50 MiB; path `<org>/<project>/<task>/<attachment id>`. Insert and select need the project; delete needs uploader or manager. Archived projects take no new files.
- Handler: any project member adds; uploader or manager removes; the path must match the row (000003 checks it too). Removing reads the path before it deletes the row.

**Produces:**

```ts
type FileState = 'pending' | 'ready' | 'failed'
createFiles(deps): { add(task, file: File): Promise<void>; open(att): Promise<Blob>; state(id): FileState; retry(id): Promise<void>; discard(id): Promise<void>; clear(): Promise<void> }
```

`add` stores the blob in IndexedDB and writes the row; the blob uploads when online, with retry. Opened files are cached; `clear` (sign-out) and losing the project delete them. Pending uploads count as unsent changes at sign-out.

- [ ] Fail, implement, pass, commit.

### Task 12a: Description text and editor binding

**Files:** Create `packages/description/` (`copies.ts`, `lines.ts`, `history.ts`), `apps/client/src/editor/` (`binding.ts`, schema, keys, paste), `packages/domain/src/mentions.ts` (pending 1e), all with tests; browser tests in `apps/client`.

Start from `spikes/coedit/src/{binding,lines,copies,find}.mjs`. Read proofs 1c, 1d and 1e first.

**Produces:**

```ts
// packages/description
keepFormatting(text: Y.Text): Y.Text                    // before the first row, everywhere
loadDescription(rows: string[], opts?: { keepDeleted?: boolean }): Y.Doc   // one step, surplus copies dropped
plainText(doc: Y.Doc): string
lostText(rows: string[]): { text: string; line: string | null; client: number }[]
// apps/client/src/editor
class LineBinding { receive(update: Uint8Array, origin: unknown): void; readonly waiting: boolean; destroy(): void }
```

- Layout as proved: one `Y.Text`, a `Y.Map` as each line's end, the map `kinds` for kind, indent and tick, the map `copies` for undo. The map `copies` is never emptied.
- Remote updates enter only through `receive`. While `waiting` (somebody composes), nothing is applied and the caller sends no rows.
- Add what the spike lacks: list numbers, "- " and "1. " at the start of a line, a toolbar, copying out as real lists, code lines drawn as one block, and a limit on how long remote changes wait. No line dragging or move-line keys.
- Mentions, `mentionsOf` and how a mention is stored: **pending 1e.**

- [ ] Move the spike's cases into permanent tests, since Task 19 deletes `spikes/`: the 24 cases of proof 1, the written undo cases, the random edits with undo for two to four people (fewer runs per commit, all of them by a separate command), and the browser suite in Chromium and WebKit. The two known failures about moving a line are left out and named.
- [ ] Fail, implement, pass, commit.

### Task 12b: Version history

**Files:** Create `supabase/migrations/20261227000006_stage2a_history.sql`, `jobs/compactUpdates.ts`, `jobs/ageHistory.ts`, `routes/history.ts`; modify `app.ts`, `index.ts`, the table lists in `streams.test.ts`; tests `history.test.ts`, `compactUpdates.test.ts`.

Tables, all with `org_id`, `project_id`, `task_id`, deleted with the task, RLS on, no client grants, in no stream:

| Table | Columns |
|---|---|
| `description_history` | data (with deleted text), updated_at; one row per task |
| `description_versions` | snapshot, author_membership_ids, at |
| `description_lost_text` | text, line, author_membership_id, at |
| `description_clients` | client_id, membership_id, at; unique(task, client) |

`task_updates.author_membership_id` becomes nullable: null marks the server's compacted row.

`compactUpdates(sql, now)`: for a task with over 50 rows older than a minute, or any uncompacted row older than an hour, in one transaction under the company lock and without `auth.uid()` (otherwise it counts as an edit):

1. Load the history row and the new rows, **never the compacted row**: its gaps would replace the text in history.
2. Record client ids and look for lost text, before anything is merged.
3. Write the history row with deleted text (`gc: false`) and a version (`Y.encodeSnapshot`).
4. Write one compacted row without deleted text, and delete the rows it replaces.

`ageHistory(sql, now)`: daily, removes text deleted over 90 days ago from the history row, and versions and lost text older than that.

Routes, online only: `GET /orgs/:orgId/tasks/:id/history` (versions and lost text), `GET …/history/:versionId` (that version's document), for anyone who can read the task **(proposed)**; `DELETE …/history`, admins only, keeps the current text **(proposed)**.

- [ ] First prove the 90 days: one history row holds deletions of every age, and no proof has removed only the old ones. Try using the version from 90 days ago to decide what was already deleted. **Stop and report if newer deletions, versions or the current text are damaged.**
- [ ] Ask the user to confirm the two proposed rules before building the routes.
- [ ] Tests: after compaction plus a late offline update the document equals the uncompacted one; the compacted row has no deleted text; every typed word is in history; a version equals what was saved; a row waiting for a missing one survives compaction; a description with one old row is compacted; text deleted 91 days ago is gone and 89 days ago is there; an outsider, a removed member and another company get nothing.
- [ ] Fail, implement, pass, commit.

### Task 13: Client data

**Files:** Modify `data/schema.ts`, `lib/changes.ts`, `ops.ts` (`CLIENT_SCHEMA = 2`); create `data/{projects,tasks,comments,onDemand,description}.ts` with tests.

**Produces** (all take the local database and write through `writeChanges`):

```ts
createProject(db, me, { name, key, colour }): Promise<string>   // project, self as manager, four statuses with colours
addProjectMember / setMemberRole / removeProjectMember / saveStatus / deleteStatus(db, id, moveTo) / saveLabel / deleteLabel / archiveProject / unarchiveProject
createTask(db, me, { projectId, title, parentId?, statusId?, assigneeId? }): Promise<string>
updateTask(db, id, patch) / moveTask(db, id, statusId, before, after) / pickUpTask / binTask / restoreTask / setTaskLabels
addComment / editComment / deleteComment / markRead
openProject(db, projectId): () => void          // on-demand subscription, 7-day TTL
openDescription(db, taskId, me, { canEdit }): { doc: Y.Doc; bind(binding: LineBinding): void; flush(): Promise<void>; close(): void }  // batches 500 ms; flushes on hide
loadHistory(orgId, taskId) / loadVersion(orgId, taskId, versionId)   // online only
```

- `openDescription` calls `keepFormatting` first, hands every remote row to `binding.receive`, and writes no row while `binding.waiting`. With `canEdit` false it never writes: an editor can change the document just because it received something.
- When a row of a description is refused, the rows of it still queued are dropped and shown with it, and the `Y.Doc` is rebuilt from the server's rows before the next edit. The refused text is read by applying the rows to a copy of the server's document; alone they give nothing.
- A row over 256 KiB is not queued: the editor says so at once and takes the edit back. Undoing the deletion of 1,000 lines already makes about 290,000 of the 349,528 characters allowed.
- `openProject` subscribes only when the project is archived or not one's own, and keeps the subscription object while it is open. No access looks like an empty project, so check the project list. Retry a checkpoint wait right after subscribing. An expired project leaves only at the next connection.
- `lib/changes.ts` describes refused project changes in words, with the typed text of titles, comments and descriptions, and a copy button on the unsynced screen.

- [ ] Tests with the node SQLite test database, plus two-client tests against the test stack for Review Focus 1, 2, 3 and 5.
- [ ] Fail, implement, pass, commit.

### Task 14: Mockup (user approval)

**Files:** Create `docs/superpowers/mockups/stage-2a-projects.html`.

- [ ] Board, list, task panel, My tasks and Inbox, version history, a list of lost text and "Send test alert", light and dark, with stage 1's tokens. **Stop for the user's approval before Tasks 15–18.** Commit.

### Task 15: Project screens

**Files:** Create routes `Projects.tsx`, `ProjectSettings.tsx`, `ProjectBin.tsx`, new-project dialog, with tests; modify `App.tsx`, `Shell.tsx`, `PersonPanel.tsx`.

- Routes `/c/:slug/projects`, `/c/:slug/p/:key/:taskId?`, `…/p/:key/settings`, `…/p/:key/bin`. Sidebar lists my unarchived projects. The person panel gains the admin's "Can manage projects" switch (online only). Permanent delete asks for the name.

- [ ] Component tests per control, including disabled reasons; e2e: create, add people, archive, restore. Commit.

### Task 16: Board, list, filters, My tasks

**Files:** Create routes `Project.tsx`, `MyTasks.tsx`, components for card, row and filters, with tests.

- Board columns are statuses; drag with `@dnd-kit` and a keyboard alternative; cards a person may not move cannot be dragged and say why. List nests subtasks. Filters: assignee, status, priority, label, due. My tasks: overdue, today, this week, later, no date, in the person's time zone.

- [ ] Tests include a task without a number and two tasks with equal positions. e2e in Chromium, WebKit, Firefox. Commit.

### Task 17: Task panel

**Files:** Create `apps/client/src/components/task/*` with tests; use the editor of Task 12a.

- Title, status, assignee, due, priority, labels, subtasks, description (co-edited, `@` mentions project people; details pending 1e), files, comments, task history, and the description's versions (read-only, copy button, says when offline). Everything a person may not change is read-only and says why. Pick-up button. Links in text open only `http`, `https` and `mailto`; pasted HTML is reduced to the editor's schema.

- [ ] Component tests; a two-browser e2e typing in one description, and offline then reconnect, in Chromium, WebKit and Firefox (no proof ran in Firefox). Commit.
- [ ] Write a short checklist for the user, taken from "What a person has to try" in proof 1c: input methods, Safari, the Mac app, the clipboard. **Stop until the user has tried it on the real panel**, and fix what they find.

### Task 18: Inbox, alerts, keyboard

**Files:** Create `Inbox.tsx`, `lib/alerts.ts`; modify `CommandPalette.tsx`, `ShortcutsDialog.tsx`, `lib/shortcuts.ts`, `apps/desktop/src/main.ts`.

- Unread count in the sidebar; mark read; a click opens the task. Alerts only for notifications that arrive while running, never the backlog at first sync, once across tabs. Allow `notifications` for the app's origin in the Mac app (`ALLOWED` in `main.ts`) and browser permission asked from a button. A "Send test alert" button **(proposed)** with a line on where to allow alerts, since the app cannot tell that macOS blocks them. Email switch on Home. Keys `C`, `A`, `S`, `P`; ⌘K finds projects.
- Needs Task 3 closed. Tests can check only that an alert was asked for, and need Playwright's `channel: 'chromium'`; what appears and what a click does is checked by hand.

- [ ] Fail, implement, pass, commit.

### Task 19: Acceptance

**Files:** e2e specs in `apps/client` and `apps/desktop`; the notes file; `README` of the workspaces if present.

- [ ] Journey: manager creates a project, member works offline, reconnect, both agree; web and packaged Mac. Two people undo the same deletion offline; an older version still shows the deleted text.
- [ ] Data of Task 2: board of 500 tasks and My tasks under 200 ms; record first sync.
- [ ] All suites, workspace lint, typecheck, old app `npm test` and build. Check that Task 12a's tests replace the spike's, then delete `spikes/`. Record results and what only a person can check. Commit.
