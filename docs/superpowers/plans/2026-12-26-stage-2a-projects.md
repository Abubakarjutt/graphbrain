# Stage 2a Projects Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Projects, tasks, comments, files, notifications and co-edited task descriptions, offline, on web and Mac.

**Architecture:** As stage 1: the client reads local SQLite synced by PowerSync; writes queue to `POST /sync/transactions`, where one handler per table checks permission; RLS is the second line. Everything below a project carries `project_id`, so access and sync are decided by project alone. Rules that must hold however a row changes (numbers, unassigning, history, notifications) are database triggers.

**Tech Stack:** as stage 1, plus Yjs, Tiptap 3 (collaboration, mention) and @dnd-kit.

**Spec:** `docs/superpowers/specs/2026-12-26-stage-2a-projects-design.md`. Read it and this plan's task together.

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
- New migrations are `supabase/migrations/20261227*.sql`; do not edit applied ones.
- TDD: write the test, see it fail, implement, see it pass, commit. Workspace lint and typecheck stay clean.

## Review Focus

1. Description text typed offline, then refused (task reassigned): recoverable, and gone from the shared document (Tasks 9, 13).
2. A person removed from a project: its rows and files leave the device; nothing queued for it is applied (Tasks 6, 13).
3. Two devices reorder the same column or type in one description offline: nothing lost or duplicated, order stable (Tasks 4, 9).
4. A task created offline has no number yet: every screen and search works (Tasks 16, 17).
5. No manager left, a status deleted while in use, a project archived with changes queued: nothing stuck (Tasks 7, 8, 13).

## File Structure

- `packages/domain/src/`: `projects.ts` (who may do what), `tasks.ts` (statuses, priorities, keys), `position.ts`, `mentions.ts`.
- `apps/server/src/write/handlers/`: one file per new table. `apps/server/src/routes/projects.ts` (online-only). `apps/server/src/jobs/`: `compactUpdates.ts`, `emailUnread.ts`, `emptyBin.ts`, `ageProjects.ts`.
- `apps/client/src/data/`: `projects.ts`, `tasks.ts`, `comments.ts`, `files.ts`, `onDemand.ts`, `description.ts`.
- `apps/client/src/routes/`: `Projects.tsx`, `Project.tsx`, `ProjectSettings.tsx`, `ProjectBin.tsx`, `MyTasks.tsx`, `Inbox.tsx`. `apps/client/src/components/task/`: the panel and its parts.

---

### Task 1: Proof, co-edited rich text (gate)

**Files:** Create `spikes/coedit/` (deleted in Task 19), `docs/superpowers/notes/stage-2a-proofs.md`.

- [ ] Two and then three headless Tiptap editors with `Collaboration` over separate `Y.Doc`s, each update batched every 500 ms into base64 rows.
- [ ] Offline edits: overlapping deletions, formatting across another's insertion, list and checkbox changes. Exchange rows in every order. Expected: identical documents, no duplicated text.
- [ ] Compaction: merge the rows with `Y.mergeUpdates` while one client holds unsent edits, then deliver them. Expected: they apply; nothing is lost or doubled.
- [ ] Refusal: drop one client's rows and rebuild its document from the server rows. Expected: its text is gone from the document, and can be extracted as plain text from the dropped rows applied to a copy.
- [ ] Through PowerSync on the test stack with two accounts. Record results and row sizes. **Stop and report if any case fails.** Commit.

### Task 2: Proof, sync scale and on-demand projects (gate)

**Files:** Create `spikes/scale/`; add to the notes.

- [ ] A throwaway schema and streams on the test stack: 300 people, 200 projects, 20,000 tasks; one person in 50 projects, one admin in none.
- [ ] Measure buckets per user and first sync for the member (limit 1,000 and 30 s).
- [ ] A stream with `auto_subscribe: false` and a `project_id` subscription parameter, filtered by a server-side query (member projects, or admin's company). Expected: the admin receives the project asked for; an outsider asking for it receives nothing; unsubscribing with a 7-day TTL keeps it offline.
- [ ] A stream query that joins membership and unarchived projects. Expected: archiving removes the rows.
- [ ] Record the stream YAML that works; Task 6 uses it. **Stop and report if the limits or the isolation fail.** Restore the test stack's streams. Commit.

### Task 3: Proof, system alerts (gate)

**Files:** Create `spikes/alerts/`; add to the notes. Modify nothing shipped.

- [ ] A page calling the web `Notification` API: Playwright Chromium, Firefox, WebKit, and the packaged unsigned Mac app with `notifications` allowed in `apps/desktop`'s permission handler in a test build.
- [ ] Record what appears, what a click does, and what cannot be automated (list it "to check by hand"). **Stop and report if the Mac app cannot show one.** Commit.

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
type TaskFacts = { assigneeId: string|null; createdById: string; parentAssigneeId: string|null; isSubtask: boolean; touched: boolean }
type TaskRights = { editAll: boolean; editText: boolean; assign: boolean; pickUp: boolean; addSubtask: boolean; delete: boolean }
taskRights(a: Actor, t: TaskFacts): TaskRights
canCreateTask(a: Actor, t: { assigneeId: string|null; parent: { assigneeId: string|null } | null }): boolean
positionBetween(before: string|null, after: string|null): string   // compares with plain < ; callers sort by (position, id)
projectKeySchema  // ^[A-Z][A-Z0-9]{1,5}$
suggestKey(name: string): string
mentionsOf(doc: unknown): string[]   // ids of 'mention' nodes, unique
PRIORITIES, STATUS_CATEGORIES, DEFAULT_STATUSES
// RejectionCode gains: 'not_on_project' | 'project_archived' | 'last_manager' | 'last_status'
```

Rules (spec section 4): a manager or admin gets every right except `pickUp` when assigned. A member: `editAll` if they are the assignee, or the parent's assignee for a subtask; `editText` if `editAll`, or they created it and it is unassigned; `assign` only for a subtask of their task; `pickUp` if unassigned; `addSubtask` if not a subtask and assigned to them; `delete` if they created it and it is not `touched`. A person not on the project has none.

- [ ] A table test with every cell of the spec's table and every member bullet, including: a manager role without the permission acts as a member; a guest member equals a member; `canCreateTask` allows a member only `null` or self, except any assignee under a parent assigned to them, and no subtask under others' tasks.
- [ ] `positionBetween`: 1,000 inserts at the front, end and one gap stay strictly ordered; `positionBetween(x, x)` returns something greater than `x`.
- [ ] Fail, implement, pass, commit.

### Task 5: Database tables and triggers

**Files:** Create `supabase/migrations/20261227000001_stage2a_schema.sql`, `…02_stage2a_triggers.sql`; `apps/server/test/projects.schema.test.ts`.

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
- Deleting (setting `deleted_at`) or restoring a task does the same to its subtasks.
- `task_events` for title, status, priority, due date, assignee, labels, deleted; description edits at most one event per person per hour.
- Removing a project member, or deactivating a membership: unassign their unfinished tasks and subtasks.
- `notifications` per spec section 9, never to the actor; `comment` to assignee, creator and earlier commenters, one per person, `mention` winning over `comment`; `description_mentions` notifies ids newly added; only people who can see the project; `unassigned` to managers; `no_manager` to admins when a deactivation or a lost permission leaves a project without one.
- Audit triggers for `projects` and `project_members`.
- RLS enabled and all access revoked (policies come in Task 6). Add the tables to the publication.

- [ ] Tests insert as owner with `auth.uid()` set, one per trigger rule above, including: two projects with key `WEB` become `WEB` and `WEB2`; finished tasks keep their assignee on removal; nobody is notified of their own change.
- [ ] Fail, implement, pass, commit.

### Task 6: Access rules and sync streams

**Files:** Create `supabase/migrations/20261227000003_stage2a_rls.sql`; modify `infra/powersync/sync-streams.yaml`, `apps/server/test/{rls,streams}.test.ts`; create `apps/server/test/projects.matrix.test.ts`.

- Helpers: `private.my_project_ids()`, `private.my_managed_project_ids()` (admin: all company projects; manager with permission: theirs). A new project with no members is visible to and manageable by its creator, so that one transaction can create it.
- RLS and column grants mirror Task 4. Clients never write `number`, `next_number`, `task_events`, `project_people`; on `notifications` only `read_at`.
- Streams (use the forms Task 2 proved): **project** (my unarchived projects: statuses, labels, tasks, task_labels, task_updates, comments, attachments, task_events where `synced`); **project list** (my projects and their members; admins: all of the company's); **on demand** `project_open(project_id)` (the project stream's tables for one readable project, also archived) and `task_history(task_id)`; **guest people** from `project_people`; **mine** (notifications where `synced`). Add `can_manage_projects` to membership rows and `email_notifications` to own profile.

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
- DELETE means the bin (sets `deleted_at`); restore is a PATCH of `deleted_at` to null by a manager. Editing a task in the bin is `not_found`.
- Status and labels must belong to the task's project.

- [ ] Tests: each member bullet allowed and its near miss refused; two people picking up one task; assign to a removed person; status deleted meanwhile; change to a binned task.
- [ ] Fail, implement, pass, commit.

### Task 9: Write API, comments and descriptions

**Files:** Create handlers `comments.ts`, `taskUpdates.ts`, `notifications.ts`, `jobs/compactUpdates.ts`; add `yjs` to the server; tests `comments.write.test.ts`, `descriptions.test.ts`.

- Comments: any project member adds; own edit and delete; managers delete any. `mentions` must be ids of project people, others are dropped. Deleting sets `deleted_at` and empties `body`.
- `task_updates`: PUT only, needs `editText`; `data` must be base64 that `Y.applyUpdate` accepts, at most 256 KiB.
- `notifications`: PATCH `read_at` on one's own.
- `compactUpdates(sql, now)`: for a task with over 50 rows older than a minute, insert `Y.mergeUpdates` of them and delete them, in one transaction under the company lock.

- [ ] Tests: each rule; an update from someone who just lost the task is refused and recorded; after compaction plus a late offline update the document equals the uncompacted one.
- [ ] Fail, implement, pass, commit.

### Task 10: Online-only actions

**Files:** Create `apps/server/src/routes/projects.ts`, `jobs/emptyBin.ts`, `jobs/ageProjects.ts`, `storage.ts`; modify `app.ts`, `env.ts`, `index.ts`, `.env.example`; test `projects.routes.test.ts`.

- `PATCH /orgs/:orgId/members/:id/manage-projects` `{ allowed: boolean }`, admins only, 204.
- `DELETE /orgs/:orgId/projects/:id` `{ confirmName: string }`, admins only; 400 `name_mismatch` otherwise. Removes rows, then stored files.
- `emptyBin`: daily, tasks binned over 30 days, with their files. `ageProjects`: daily, `synced = false` for events and notifications over 90 days.
- `storage.ts`: `removeFiles(paths: string[]): Promise<void>` with a new `SUPABASE_SECRET_KEY` setting (server only, never logged).

- [ ] Fail, implement, pass, commit.

### Task 11: Email for unread items

**Files:** Create `jobs/emailUnread.ts`; modify `mail.ts`, `index.ts`; test `emailUnread.test.ts`.

- `SendMail` takes `{ to, subject, text }`; `invitationMessage` still builds invitations.
- Every 5 minutes: unread, unemailed notifications older than 30 minutes, one mail per person with `email_notifications` on and still able to see the project; task titles and web links, no comment text; titles stripped of control characters like company names are. Set `emailed_at` only after a send succeeds.

- [ ] Tests with a fake mailer: timing, grouping, switched off, lost access, a failing send retried, two companies in one mail are kept apart.
- [ ] Fail, implement, pass, commit.

### Task 12: Files

**Files:** Create `supabase/migrations/20261227000004_stage2a_files.sql`, handler `attachments.ts`, `apps/client/src/data/files.ts` with tests; server test `files.test.ts`; check the test stack's `config.toml` allows 50 MiB.

- Private bucket `task-files`, 50 MiB; path `<org>/<project>/<task>/<attachment id>`. Insert and select need the project; delete needs uploader or manager. Archived projects take no new files.
- Handler: any project member adds; uploader or manager removes; the path must match the row.

**Produces:**

```ts
type FileState = 'pending' | 'ready' | 'failed'
createFiles(deps): { add(task, file: File): Promise<void>; open(att): Promise<Blob>; state(id): FileState; retry(id): Promise<void>; discard(id): Promise<void>; clear(): Promise<void> }
```

`add` stores the blob in IndexedDB and writes the row; the blob uploads when online, with retry. Opened files are cached; `clear` (sign-out) and losing the project delete them. Pending uploads count as unsent changes at sign-out.

- [ ] Fail, implement, pass, commit.

### Task 13: Client data

**Files:** Modify `data/schema.ts`, `lib/changes.ts`, `ops.ts` (`CLIENT_SCHEMA = 2`); create `data/{projects,tasks,comments,onDemand,description}.ts` with tests.

**Produces** (all take the local database and write through `writeChanges`):

```ts
createProject(db, me, { name, key, colour }): Promise<string>   // project, self as manager, four statuses
addProjectMember / setMemberRole / removeProjectMember / saveStatus / deleteStatus(db, id, moveTo) / saveLabel / deleteLabel / archiveProject / unarchiveProject
createTask(db, me, { projectId, title, parentId?, statusId?, assigneeId? }): Promise<string>
updateTask(db, id, patch) / moveTask(db, id, statusId, before, after) / pickUpTask / binTask / restoreTask / setTaskLabels
addComment / editComment / deleteComment / markRead
openProject(db, projectId): () => void          // on-demand subscription, 7-day TTL
openDescription(db, taskId, me): { doc: Y.Doc; flush(): Promise<void>; close(): void }  // batches 500 ms; flushes on hide
```

- When local rows of a description are removed (refused), the `Y.Doc` is rebuilt, so refused text does not linger or get resent.
- `lib/changes.ts` describes refused project changes in words, with the typed text of titles, comments and descriptions, and a copy button on the unsynced screen.

- [ ] Tests with the node SQLite test database, plus two-client tests against the test stack for Review Focus 1, 2 and 5.
- [ ] Fail, implement, pass, commit.

### Task 14: Mockup (user approval)

**Files:** Create `docs/superpowers/mockups/stage-2a-projects.html`.

- [ ] Board, list, task panel, My tasks and Inbox, light and dark, with stage 1's tokens. **Stop for the user's approval before Tasks 15–18.** Commit.

### Task 15: Project screens

**Files:** Create routes `Projects.tsx`, `ProjectSettings.tsx`, `ProjectBin.tsx`, new-project dialog, with tests; modify `App.tsx`, `Shell.tsx`, `PersonPanel.tsx`.

- Routes `/c/:slug/projects`, `/c/:slug/p/:key/:taskId?`, `…/p/:key/settings`, `…/p/:key/bin`. Sidebar lists my unarchived projects. The person panel gains the admin's "Can manage projects" switch (online only). Permanent delete asks for the name.

- [ ] Component tests per control, including disabled reasons; e2e: create, add people, archive, restore. Commit.

### Task 16: Board, list, filters, My tasks

**Files:** Create routes `Project.tsx`, `MyTasks.tsx`, components for card, row and filters, with tests.

- Board columns are statuses; drag with `@dnd-kit` and a keyboard alternative; cards a person may not move cannot be dragged and say why. List nests subtasks. Filters: assignee, status, priority, label, due. My tasks: overdue, today, this week, later, no date, in the person's time zone.

- [ ] Tests include a task without a number and two tasks with equal positions. e2e in Chromium, WebKit, Firefox. Commit.

### Task 17: Task panel

**Files:** Create `apps/client/src/components/task/*` with tests; add Tiptap, collaboration and mention packages.

- Title, status, assignee, due, priority, labels, subtasks, description (co-edited, `@` mentions project people), files, comments, history. Everything a person may not change is read-only and says why. Pick-up button. Links in text open only `http`, `https` and `mailto`; pasted HTML is reduced to the editor's schema.

- [ ] Component tests; a two-browser e2e typing in one description, and offline then reconnect. Commit.

### Task 18: Inbox, alerts, keyboard

**Files:** Create `Inbox.tsx`, `lib/alerts.ts`; modify `CommandPalette.tsx`, `ShortcutsDialog.tsx`, `lib/shortcuts.ts`, `apps/desktop/src/main.ts`.

- Unread count in the sidebar; mark read; a click opens the task. Alerts only for notifications that arrive while running, never the backlog at first sync, once across tabs. Allow `notifications` for the app's origin in the Mac app and browser permission asked from a button. Email switch on Home. Keys `C`, `A`, `S`, `P`; ⌘K finds projects.

- [ ] Fail, implement, pass, commit.

### Task 19: Acceptance

**Files:** e2e specs in `apps/client` and `apps/desktop`; the notes file; `README` of the workspaces if present.

- [ ] Journey: manager creates a project, member works offline, reconnect, both agree; web and packaged Mac.
- [ ] Data of Task 2: board of 500 tasks and My tasks under 200 ms; record first sync.
- [ ] All suites, workspace lint, typecheck, old app `npm test` and build. Delete `spikes/`. Record results and what only a person can check. Commit.
