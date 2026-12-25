# Stage 1: Foundation

**Date:** 2026-12-25
**Status:** Draft, awaiting review
**Parent:** [Overall design](2026-12-25-graphbrain-platform-design.md)

Entries marked **(my call)** were not discussed.

## 1. Outcome

A person signs up, creates a company and invites colleagues (online), then builds the department tree and sets line managers, online or offline, in the Mac app or a browser. Everyone sees the same result after syncing. This proves sync, permissions and the interface before any product feature depends on them.

## 2. Scope

**In:** email and password sign-in and magic links, company creation, invitations, people directory and profiles, departments and nested teams, line managers, company roles, audit log, sync, sync status, app shell, design system, command palette (navigation and people), light and dark, Mac app and installable web app.

**Out:** projects, pages and other current features (stage 2); leave and time (3); single sign-on, billing, signed builds and auto-update (5).

The existing Next app at the repository root is left untouched. New code lives in `apps/` and `packages/`.

## 3. Proofs before building

Throwaway spikes. If one fails, stop and revise the design.

1. PowerSync web SDK inside Electron: local database persists across restarts, works offline, syncs on reconnect.
2. The same in Chrome, Safari and Firefox, as an installed web app reloaded offline.
3. Two offline clients edit one Yjs text stored as update rows, and converge. Stage 1 ships no editor, but stage 2 depends on this.
4. Sync queries for the permission rules below, with 300 people and 50 departments, stay within the bucket limits.
5. PowerSync service licence read and recorded.

## 4. Data model

All ids are UUIDs created on the client. Company-owned tables have `org_id`, `created_at`, `updated_at`.

| Table | Columns | Rules |
|---|---|---|
| `orgs` | name, slug, timezone, currency | slug unique |
| `profiles` | id (the auth user id), email, full_name, avatar_path, timezone | one per auth user; synced to its owner only |
| `memberships` | org_id, user_id, role, status (`active`, `deactivated`), title, manager_membership_id, and a trigger-kept copy of the profile's name, email, avatar and timezone | unique (org, user); manager in same org; no cycles |
| `invitations` | org_id, email, role, department_id, token_hash, expires_at, accepted_at, revoked_at | expires after 7 days **(my call)**; never synced to devices with the token |
| `departments` | org_id, name, parent_id, lead_membership_id, archived_at | no cycles; depth at most 6 **(my call)** |
| `department_members` | org_id, department_id, membership_id | a person may be in several |
| `department_closure` | org_id, ancestor_id, descendant_id | maintained by trigger, server only |
| `audit_events` | org_id, actor_id, action, entity, entity_id, before, after, at, synced | append-only, written by database triggers |
| `applied_transactions` | client_tx_id, user_id, at | makes retries safe |
| `write_rejections` | user_id, org_id, client_tx_id, reason_code, message, payload, dismissed_at | synced to its author only |

Removing a person deactivates the membership. Rows are not deleted, so history keeps names. Departments are archived, not deleted.

## 5. Permissions

| Action | Admin | HR | Finance | Member | Guest |
|---|---|---|---|---|---|
| See the people directory | yes | yes | yes | yes | only people sharing a department |
| Edit own profile | yes | yes | yes | yes | yes |
| Invite people | yes | yes, non-admin roles | no | no | no |
| Change roles | yes | no | no | no | no |
| Deactivate people | yes | yes, not admins | no | no | no |
| Edit departments and line managers | yes | yes | no | no | no |
| Company settings | yes | no | no | no | no |
| Read audit log | yes | no | no | no | no |

Finance matches Member until stage 4. The client role is added in stage 4. A company always keeps at least one active admin. Department leads get no extra rights in stage 1.

## 6. Sync

One local database per signed-in user, holding all of that user's companies. Streams:

- **Own:** my profile, memberships and rejections.
- **Company:** for each active non-guest membership: org, memberships, departments, department members. Profile details travel on memberships, so everything is partitioned by company.
- **Guest:** my departments and the people in them.
- **Admin and HR:** invitations (without token), so whoever can invite can see what is pending.
- **Admin:** audit events from the last 90 days **(my call)**.

Deactivation removes the company's rows from the device at its next sync.

## 7. Write API

`POST /sync/transactions` with the Supabase access token:

```json
{ "clientTxId": "uuid", "ops": [ { "op": "PUT|PATCH|DELETE", "table": "departments", "id": "uuid", "data": {} } ] }
```

- The transaction applies completely or not at all.
- Each table has a handler that checks permission and rules, using `packages/domain`. Unknown tables and columns are rejected.
- A rule or permission failure returns 200, records a `write_rejections` row and ends that transaction, so the queue is not blocked.
- A temporary failure returns 5xx and the client retries with backoff.
- An expired session returns 401: the client refreshes, or asks for sign-in while keeping the queue.
- A repeated `clientTxId` is acknowledged without applying again.

Online-only actions are separate endpoints: create company, send, revoke and accept invitation, change role, deactivate.

## 8. Interface

```
┌──────────────┬─────────────────────────────────────┬──────────────┐
│ Company ▾    │ People            [Filter] [Invite] │ Sara Khan    │
│ ⌘K Search    │─────────────────────────────────────│ Designer     │
│ Home         │ Name      Title    Department  Role │ Reports to … │
│ People       │ …                                   │ Departments  │
│ Departments  │ …                                   │              │
│ Settings     │                                     │ [Edit]       │
│ ● Synced     │                                     │              │
└──────────────┴─────────────────────────────────────┴──────────────┘
```

- **Screens:** sign in, sign up, accept invitation, create company, home (profile and pending items), people, person panel, departments tree, company settings, audit log, unsynced changes.
- **Sync status:** always visible: Synced, Syncing, Offline with a count, or Needs attention.
- **Keyboard:** ⌘K palette, arrows and Enter in lists, Esc closes panels. Every shortcut has a visible control too.
- **Online-only controls** are disabled offline and say why.
- **Accessibility:** WCAG 2.1 AA contrast, full keyboard use, visible focus.
- The visual direction (Linear-like) gets a mockup for approval before screens are built.

## 9. Mac app

- Loads the bundled client through a private `app://` protocol. No local web server.
- Context isolation on, Node integration off, a narrow preload bridge.
- Refresh token stored with Electron `safeStorage`.
- `graphbrain://` links open invitations and magic links.
- Native menus, remembered window size, standard shortcuts.

## 10. Errors and edge cases

| Case | Behaviour |
|---|---|
| Sign out with unsynced changes | Warn and list them; discarding needs confirmation |
| Access removed while changes are queued | Changes rejected and shown; local company data removed |
| Two admins offline make each other the other's manager | Second to sync is rejected as a cycle |
| Invitation expired, revoked, used, or for another email | Distinct message for each |
| Local database unreadable or schema too old | Keep the upload queue, re-download the rest |
| Browser denies persistent storage | Persistent notice that offline data may be cleared |
| Client too old for the server | Ask to update; keep queued changes |

## 11. Testing

- **Unit:** domain rules and permissions (Vitest).
- **Integration:** local Supabase and PowerSync. Every cell of the permission table is checked through both the write API and the sync streams, plus a cross-company case for each table.
- **Sync:** two clients, offline edits, conflicts, rejection, retry, revocation.
- **End to end:** Playwright in the browser and against the Electron app.

## 12. Done when

- The outcome in section 1 works in the Mac app and in Chrome, Safari and Firefox.
- With the network off, the app starts, shows data and accepts edits, and they arrive after reconnect.
- Cross-company tests find no way to read or change another company's data.
- With 300 people synced, opening any screen takes under 200 ms and first sync under 30 seconds **(my call)**.
- Admin actions appear in the audit log.

## 13. Left to the implementation plan

Component library details, router, state helpers, server framework, migration file layout, local development scripts.
