# Stage 1 Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Companies, people, departments and roles in an offline-first Mac and web app, with permissions enforced on both sync and writes.

**Architecture:** A Vite React client reads only from a local PowerSync database and queues writes. A Node API applies each queued transaction to Supabase Postgres under the caller's identity. Sync Streams decide what reaches each device. Electron loads the built client from disk.

**Tech Stack:** npm workspaces, TypeScript, Vite, React 19, React Router, PowerSync (`@powersync/web`, `@powersync/node`), Hono, `postgres` driver, Zod, Supabase, Tailwind 4, Electron, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md` (parent: `2026-12-25-graphbrain-platform-design.md`)

## Global Constraints

- Do not modify behaviour of the root Next app, `src/` or `electron/`. New code goes in `apps/` and `packages/`.
- Client screens never wait on the network. They read local data only.
- Ids are UUIDs made on the client. Every synced table has a single `id` column.
- Every company-owned table has `org_id`, `created_at`, `updated_at`.
- Invitations expire after 7 days. Departments nest at most 6 levels. Sessions require sign-in after 14 days without server contact.
- Audit events older than 90 days are not synced.
- At 300 people: any screen opens in under 200 ms, first sync under 30 s. At most 1,000 sync buckets per user.
- WCAG 2.1 AA contrast. Every keyboard shortcut also has a visible control.
- PowerSync, Electron and Supabase APIs change often: read current docs (https://docs.powersync.com/llms.txt) before writing code against them, and record versions installed.
- Secrets live in git-ignored `.env` files. The client and desktop builds contain only public keys.

## Review Focus

1. A second person signs in on the same device after someone signed out: they see none of the first person's data (Task 11).
2. The web app is open in two tabs and both edit: nothing is lost or applied twice (Task 11).
3. An invitation sent to `Sara@Acme.com` is accepted by `sara@acme.com`: it works (Task 8).
4. A department or person name that is blank, only spaces, or over 120 characters: rejected with a message, on device and server (Task 5).
5. A department is archived on one device while another adds a person to it offline: the addition is rejected and reported (Task 9).

## File Structure

```text
packages/domain/src/     roles.ts, permissions.ts, tree.ts, validation.ts, ops.ts
packages/ui/src/         tokens.css, components used by the client
apps/server/src/         env.ts, db.ts, auth.ts, app.ts, routes/, write/, jobs/, mail.ts
apps/server/test/        helpers/ (users, companies, headless sync client), *.test.ts
apps/client/src/         data/ (schema, db, connector, status, session), routes/, components/
apps/desktop/src/        main.ts, preload.ts, protocol.ts, tokenStore.ts
infra/powersync/         docker-compose.yml, service.yaml, sync-streams.yaml
supabase/migrations/     20261226*_stage1_*.sql (new files only)
```

**Before starting:** start Docker Desktop (it was not running on 2026-12-25) and check `docker info` succeeds. Work on a branch `stage-1-foundation`.

---

### Task 1: Workspace scaffold

**Files:** Create `packages/domain/`, `apps/server/`, `apps/client/`, `apps/desktop/`, each with `package.json` and `tsconfig.json`; `tsconfig.base.json`. Modify root `package.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.mjs`, `.gitignore`.

**Interfaces:** Produces packages `@graphbrain/{domain,ui,server,client,desktop}`, each with `test` and `typecheck` scripts.

- [ ] Add `"workspaces": ["apps/*", "packages/*"]` to the root `package.json`.
- [ ] Exclude `apps/**` and `packages/**` from the root `tsconfig.json`, Vitest and ESLint so the Next app's checks are unchanged.
- [ ] Run `npm test && npm run build` at the root. Expected: same results as before this task.
- [ ] Add one trivial test in `packages/domain`; run `npm test -w @graphbrain/domain`. Expected: 1 passed.
- [ ] Commit: `chore: add workspaces for the stage 1 apps`.

### Task 2: Proof, sync in Electron and browsers (gate)

**Files:** Create `spikes/powersync/` (throwaway, not a workspace), `infra/powersync/{docker-compose.yml,service.yaml}`, `docs/superpowers/notes/stage-1-proofs.md`.

- [ ] Run local Supabase and a self-hosted PowerSync service with one table `spike_items(id, owner_id, body)` and one stream for the owner's rows.
- [ ] In Electron (loaded through a custom `app://` protocol, not a dev server): write offline, quit, reopen. Expected: the row is still there.
- [ ] Reconnect. Expected: the row reaches Postgres, and a row inserted in Postgres appears in the app.
- [ ] Repeat in Chrome, Safari and Firefox, as an installed web app reloaded while offline.
- [ ] Record versions, VFS chosen per platform, and pass or fail for each case in the notes file.
- [ ] **Stop and report to the user if Electron or any browser fails.** Do not work around it silently.
- [ ] Commit the notes and `infra/`.

### Task 3: Proof, offline text merging and licence (gate)

**Files:** Modify `spikes/powersync/`, `docs/superpowers/notes/stage-1-proofs.md`.

- [ ] Add `spike_updates(id, doc_id, data)` holding base64 Yjs updates, append-only.
- [ ] Two offline clients insert different text into one document, then reconnect. Expected: both show identical text containing both insertions.
- [ ] Record update row count and size after 1,000 keystrokes, with and without batching updates every 500 ms.
- [ ] Read the PowerSync service licence in its repository. Record its name and whether self-hosting inside a paid product is allowed.
- [ ] **Stop and report if convergence fails or the licence forbids this use.** Commit the notes.

### Task 4: Roles and permissions

**Files:** Create `packages/domain/src/{roles.ts,permissions.ts}`, `permissions.test.ts`.

**Interfaces:** Produces:

```ts
type Role = 'admin' | 'hr' | 'finance' | 'member' | 'guest'
type Action = 'directory.viewAll' | 'profile.editOwn' | 'people.invite' | 'people.changeRole'
  | 'people.deactivate' | 'org.editStructure' | 'org.editSettings' | 'audit.read'
function can(actor: Role, action: Action, target?: { role: Role }): boolean
```

- [ ] Write a table-driven test with every cell of spec section 5, plus: `can('hr','people.invite',{role:'admin'})` is false, `can('hr','people.deactivate',{role:'admin'})` is false, and `can('admin','people.invite',{role:'admin'})` is true.
- [ ] Run it; expect failure. Implement `can`. Run; expect pass. Commit.

### Task 5: Tree rules, validation and write operations

**Files:** Create `packages/domain/src/{tree.ts,validation.ts,ops.ts}` with tests.

**Interfaces:** Produces:

```ts
function wouldCreateCycle(parentOf: Map<string,string|null>, nodeId: string, newParentId: string|null): boolean
function depthAfterMove(parentOf: Map<string,string|null>, nodeId: string, newParentId: string|null): number  // deepest level in moved subtree, root = 1
const MAX_DEPARTMENT_DEPTH = 6
const nameSchema: ZodType<string>            // trimmed, 1..120 chars
type WriteOp = { op: 'PUT'|'PATCH'|'DELETE', table: string, id: string, data?: Record<string, unknown> }
type WriteTransaction = { clientTxId: string, ops: WriteOp[] }
type RejectionCode = 'forbidden'|'invalid'|'cycle'|'too_deep'|'last_admin'|'archived'|'not_found'|'unknown_field'
```

- [ ] Tests: self-parent is a cycle; moving a node under its grandchild is a cycle; moving to `null` is not; a 3-level subtree moved under a level-4 node gives depth 7; `nameSchema` rejects `''`, `'   '` and a 121-character string, and trims `'  Ops '` to `'Ops'`.
- [ ] Fail, implement, pass, commit.

### Task 6: Database schema and rules

**Files:** Create `supabase/migrations/20261226000001_stage1_schema.sql`, `..02_stage1_triggers.sql`, `apps/server/test/helpers/db.ts`, `apps/server/test/schema.test.ts`.

**Interfaces:** Produces the tables of spec section 4, and `test/helpers/db.ts` exporting `sql`, `createUser(email): Promise<{id, email, token}>` and `createOrg(adminUserId): Promise<{orgId, membershipId}>`.

- [ ] Write failing tests that insert directly with SQL and expect:
  - a manager cycle and a department cycle raise `cycle`; a 7th level raises `too_deep`;
  - a manager from another company, or a department member from another company, is refused;
  - demoting or deactivating the only active admin raises `last_admin`;
  - `department_closure` is correct after insert, move and archive;
  - changing `profiles.full_name` updates the copy on every membership of that user;
  - inserting, updating and deleting a membership or department writes one `audit_events` row with the actor taken from `auth.uid()`;
  - `audit_events` refuses update of `before`/`after` and refuses delete.
- [ ] Write the migrations. Notes: `profiles.id` is the auth user id. `memberships` carries `full_name`, `email`, `avatar_path`, `timezone` copied by trigger. `department_members` has `id` and unique `(department_id, membership_id)`. `audit_events.synced boolean default true`. Cycle checks take a per-company advisory lock so concurrent moves cannot both pass.
- [ ] Run `supabase db reset && npm test -w @graphbrain/server`. Expected: pass. Commit.

### Task 7: Row-level security

**Files:** Create `supabase/migrations/20261226000003_stage1_rls.sql`, `apps/server/test/helpers/as.ts`, `apps/server/test/rls.test.ts`.

**Interfaces:** Produces `as<T>(userId: string, fn: (tx) => Promise<T>): Promise<T>`, which runs `fn` in a transaction with `set local role authenticated` and the user's JWT claims. Task 8 moves it to `src/db.ts` as `asUser`.

- [ ] Failing tests: for each table, a user of company B reads and changes zero rows of company A; a guest sees only memberships sharing a department; a member cannot insert a department; a deactivated user reads nothing from that company.
- [ ] Add explicit grants (new tables are not auto-exposed) and policies. `department_closure`, `applied_transactions` and `invitations.token_hash` are not readable by `authenticated`.
- [ ] Pass, commit.

### Task 8: Server and online-only actions

**Files:** Create `apps/server/src/{env.ts,db.ts,auth.ts,app.ts,mail.ts,routes/orgs.ts,routes/invitations.ts,routes/people.ts}`, tests beside under `test/`.

**Interfaces:** Produces `createApp(deps: { sql, verifyToken, sendMail, now }): Hono`, `asUser(sql, userId, fn)`, and:

| Route | Body | Success |
|---|---|---|
| `POST /orgs` | `{id, name, slug, timezone, currency}` | 201, caller is admin |
| `POST /orgs/:orgId/invitations` | `{email, role, departmentId?}` | 201 |
| `DELETE /orgs/:orgId/invitations/:id` | | 204 |
| `GET /invitations/:token` | no auth | `{orgName, email, role, state}` |
| `POST /invitations/:token/accept` | | `{orgId}` |
| `PATCH /orgs/:orgId/members/:id/role` | `{role}` | 204 |
| `POST /orgs/:orgId/members/:id/deactivate` | | 204 |

`state` is `pending | expired | revoked | accepted`. Errors are `{code, message}`: `invalid_invite` 404, `expired` / `revoked` / `already_accepted` 410, `email_mismatch` 403, `forbidden` 403, `last_admin` 409.

- [ ] Failing tests: each route's success; each error code; HR inviting an admin is 403; expiry at exactly 7 days using injected `now`; an invite to `Sara@Acme.com` accepted by `sara@acme.com`; only a hash of the token is stored; a second company cannot reuse another's slug.
- [ ] Implement. Verify Supabase JWTs locally against the project's keys. Send mail through `SMTP_URL` (local Supabase mail catcher in development). Invitation link: `{APP_URL}/invite/{token}`.
- [ ] Pass, commit.

### Task 9: Write API

**Files:** Create `apps/server/src/{routes/sync.ts,write/apply.ts,write/handlers/{profiles,memberships,departments,departmentMembers,orgs,writeRejections}.ts}`, `test/sync.test.ts`.

**Interfaces:** Consumes `can`, `WriteTransaction`, `asUser`. Produces `POST /sync/transactions` → `200 {applied: true}` or `200 {applied: false, code}`, and `applyTransaction(sql, userId, tx: WriteTransaction)`.

Writable from the client: `profiles` (own name, avatar, timezone), `orgs` (name, timezone, currency), `memberships` (title, manager_membership_id), `departments`, `department_members`, `write_rejections.dismissed_at` (own). Roles and status are never writable here.

- [ ] Failing tests:
  - a valid multi-op transaction applies; if the second op fails, neither applies;
  - permission or rule failure returns 200 with a code and stores one rejection holding the submitted payload;
  - the same `clientTxId` twice applies once;
  - `memberships.role` in a PATCH gives `unknown_field`;
  - another company's row id gives `not_found` and changes nothing;
  - a `department_members` PUT into an archived department gives `archived`;
  - a database outage returns 5xx and records nothing;
  - missing or expired token returns 401; header `x-client-schema` below the server minimum returns 426.
- [ ] Implement: run ops under `asUser` inside a savepoint; on rejection roll back to it, then record the rejection and the transaction id.
- [ ] Pass, commit.

### Task 10: Sync streams and isolation

**Files:** Create `infra/powersync/sync-streams.yaml`, `supabase/migrations/20261226000004_stage1_publication.sql`, `apps/server/src/jobs/ageAudit.ts`, `test/helpers/syncClient.ts`, `test/streams.test.ts`, `test/scale.test.ts`.

**Interfaces:** Produces `syncAs(user): Promise<{ rows(table): Promise<any[]>, execute(sql), waitForSync(), goOffline(), goOnline(), close() }>` built on `@powersync/node`, and the four stream groups of spec section 6 (`own`, `company`, `guest`, `admin`).

Company data is selected by `org_id` from the caller's active non-guest memberships. Guest data is selected by the departments the caller belongs to. `invitations` lists columns explicitly, without `token_hash`. Audit filters on `synced = true`.

- [ ] Failing tests: for every role, the exact rows of every table received; a two-company setup where nothing crosses; deactivation removes that company's rows at next sync; a guest promoted to member gains the directory; `token_hash` never appears.
- [ ] Write the streams with `config: edition: 3`. `ageAudit` sets `synced = false` after 90 days and runs daily.
- [ ] Scale test (spec proof 4): 300 people, 50 departments, one user in 3 companies and one guest in 10 departments. Expected: under 1,000 buckets each, first sync under 30 s. **Stop and report if exceeded.**
- [ ] Pass, commit.

### Task 11: Client data layer

**Files:** Create `apps/client/src/data/{schema.ts,db.ts,connector.ts,status.ts,session.ts}` with tests.

**Interfaces:** Produces:

```ts
function openDb(userId: string): PowerSyncDatabase          // file name includes userId
class Connector implements PowerSyncBackendConnector
type SyncState = { kind: 'synced' } | { kind: 'syncing' } | { kind: 'offline', pending: number } | { kind: 'attention', count: number }
function useSyncState(): SyncState
function sessionNeedsSignIn(lastContactAt: Date, now: Date): boolean   // > 14 days
function signOut(opts: { discardPending: boolean }): Promise<{ done: boolean, pending: number }>
```

- [ ] Failing tests: the connector completes a transaction on 200 (applied or rejected), keeps it on 5xx and on network error, refreshes once on 401 then asks for sign-in with the queue intact, and shows "update required" on 426; `sessionNeedsSignIn` is false at 14 days and true after; `signOut({discardPending:false})` with a queue returns `done: false` and deletes nothing; after user A signs out, user B's database has no A rows; two database instances for one user (two tabs) upload each transaction once.
- [ ] Implement. On an unreadable database: save the upload queue if readable, recreate, re-download, re-queue. Request persistent storage on web and expose whether it was granted.
- [ ] Pass, commit.

### Task 12: Visual direction and design system (user approval)

**Files:** Create `packages/ui/src/`.

- [ ] Make a clickable mockup of the People screen with its side panel, light and dark, following spec section 8.
- [ ] **Get the user's approval before building screens.**
- [ ] Build tokens and the components the mockup uses: Button, Input, Select, Dialog, SidePanel, Table, Tree, Toast, EmptyState.
- [ ] Test keyboard behaviour (focus trap in Dialog, arrows in Table and Tree) and that token text/background pairs meet 4.5:1. Commit.

### Task 13: Shell and account screens

**Files:** Create `apps/client/src/routes/{SignIn,SignUp,AcceptInvite,CreateCompany,Home}.tsx`, `components/{Shell,CompanySwitcher,SyncBadge,CommandPalette,ThemeToggle,OnlineOnly}.tsx`.

**Interfaces:** Produces `<OnlineOnly reason: string>` which disables its child offline and shows the reason.

- [ ] Component tests: each sync state renders its spec wording; ⌘K opens the palette, finds a person by partial name, Enter opens them; each invitation state shows a distinct message; `OnlineOnly` disables and explains offline.
- [ ] Implement, including magic-link and password sign-in. Pass, commit.

### Task 14: People and departments

**Files:** Create `routes/{People,Departments}.tsx`, `components/{PersonPanel,InviteDialog,DepartmentTree}.tsx`, `data/actions.ts`.

**Interfaces:** Produces local-write functions `renameDepartment`, `createDepartment`, `moveDepartment`, `archiveDepartment`, `addToDepartment`, `removeFromDepartment`, `setManager`, `updateProfile`. Each validates with `@graphbrain/domain` and checks `can` before writing.

- [ ] Tests: each action writes the expected rows offline; invalid input writes nothing and returns the message; controls the role cannot use are absent; a queued change shows "pending".
- [ ] Avatar upload goes to a Supabase Storage bucket, inside `OnlineOnly`, writable only under the user's own id (add the policy migration and a test that another user's path is refused).
- [ ] Implement. Role change and deactivation call Task 8 routes inside `OnlineOnly`. Pass, commit.

### Task 15: Settings, audit log, unsynced changes

**Files:** Create `routes/{CompanySettings,AuditLog,UnsyncedChanges}.tsx`, `components/SignOutDialog.tsx`.

- [ ] Tests: a rejection shows the reason and what was typed, and dismissing it clears "Needs attention"; signing out with pending changes lists them and needs a second confirmation; audit log is reachable by admins only; denied persistent storage shows a lasting notice.
- [ ] Implement, pass, commit.

### Task 16: Installable web app

**Files:** Create `apps/client/public/manifest.webmanifest`, service worker config in `apps/client/vite.config.ts`, `e2e/stage1/offline.spec.ts`.

- [ ] Playwright test in Chromium, WebKit and Firefox: sign in, go offline, reload, the app starts, rename a department, go online, a second browser context sees it.
- [ ] Implement so the shell and the database WASM are cached; a new version waits for reload and keeps queued changes. Pass, commit.

### Task 17: Mac app

**Files:** Create `apps/desktop/src/{main.ts,preload.ts,protocol.ts,tokenStore.ts}`, `apps/desktop/electron-builder.yml`, tests.

**Interfaces:** Preload exposes only `window.desktop = { getToken(), setToken(v), clearToken(), onDeepLink(cb) }`.

- [ ] Tests: `protocol.ts` refuses paths outside the client build; `parseDeepLink` accepts `graphbrain://invite/<token>` and `graphbrain://auth/...` and rejects anything else; `tokenStore` writes only `safeStorage`-encrypted bytes.
- [ ] Implement with context isolation on, Node integration off, native menus and remembered window size.
- [ ] `npm run dist -w @graphbrain/desktop`, open the built app with the network off. Expected: it starts and shows synced data. Commit.

### Task 18: Acceptance

**Files:** Create `e2e/stage1/{journey.spec.ts,electron.spec.ts,perf.spec.ts}`, `apps/server/test/matrix.test.ts`; modify `README.md`.

- [ ] Journey: sign up, create company, invite, accept in a second context, build departments, set managers offline, reconnect, both agree.
- [ ] Matrix: every cell of spec section 5 through both the write API or route and the sync client.
- [ ] Two offline admins make each other manager: the second to sync is rejected as a cycle.
- [ ] Performance with 300 people: every screen under 200 ms.
- [ ] Run root `npm test && npm run build`, then all workspace tests and e2e. Record results in the notes file.
- [ ] Document local setup in the README. Delete `spikes/`. Commit.
