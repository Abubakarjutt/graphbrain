# Graphbrain Platform: Overall Design

**Date:** 2026-12-25
**Status:** Draft, awaiting review

Entries marked **(my call)** were not discussed. Check those first.

## 1. Intent

Turn Graphbrain from a single-workspace knowledge app into a paid product for companies with 100+ people. It combines project management, knowledge (pages, databases, graph, AI), people's time and leave, and client invoicing.

The reason to buy one product instead of several: leave, time and workload affect the project plan directly. A manager sees that someone is away next week and that a task will slip.

## 2. Goals and non-goals

**Goals**

- Mac app and web app from one codebase, both fully usable offline.
- Strict separation between companies.
- A fast, dense, keyboard-first interface in light and dark.
- All current features kept: pages, databases and views, files, knowledge graph, search, Ask.
- Simultaneous editing of pages.

**Non-goals at launch**

- Native phone app, Windows desktop app.
- Country-specific labour law, payroll.
- Public API, accounting integrations, Microsoft Teams, GitHub and GitLab.
- SOC 2 or similar certification, languages other than English, several currencies per company.
- Keeping existing data. It may be discarded.

**Anti-goals** (failure even if the feature list is complete)

- Losing something a person typed or a time they tracked.
- Anyone seeing data from another company, or HR data they have no right to.
- A click taking visibly long because it waits on the network.

## 3. Constraints

- Built by one person with AI agents. No fixed date.
- Development uses free tiers. Real company data needs paid plans with backups.
- US company; payments through Stripe.
- AI uses a small model (for example Gemma 4 E4B), self-hosted or through its API.

## 4. Approaches for offline and sync

| Approach | For | Against |
|---|---|---|
| **A. PowerSync**: Postgres replicated to SQLite on each device, writes queued and sent to our API | Keeps Postgres and Supabase. Offline reads and writes. Permissions expressed as server-side queries | Extra service to run or pay for. Per-user sync limits shape the schema |
| B. Our own sync: outbox plus change feed over Supabase Realtime | No new vendor, full control | Ordering, partial sync and revocation are hard to get right, and would dominate the project |
| C. Everything as CRDT documents (Yjs) | One model, merges automatically | Weak at queries, permissions and rules such as leave balances |

**Recommendation: A (my call).** Electric was also considered; its current form centres on the read path, leaving offline writes to us. Yjs is still used, only for page text.

## 5. Architecture

```
Mac app (Electron) ──┐
                     ├─ one React client ─ local SQLite (PowerSync)
Web app (installable)┘            │                  ▲
                                  │ writes           │ sync (read)
                                  ▼                  │
                            API server ──► Postgres (Supabase) ──► PowerSync service
                                  │
                                  ├─ jobs: email, automations, embeddings, integrations
                                  └─ AI endpoint (configurable)
```

### 5.1 Repository layout

- `apps/client`: React single-page app built with Vite, installable on the web.
- `apps/desktop`: Electron shell that loads the built client from disk.
- `apps/server`: Node and TypeScript service: write API, jobs, webhooks, AI gateway.
- `apps/portal`: client portal (stage 4).
- `packages/domain`: types, validation and permission rules shared by client and server.
- `packages/ui`: design system.

**Leaving Next.js for the main client (my call).** The current app renders on the server and uses server actions. Neither works offline, and Next's static export supports neither server actions nor dynamic routes unknown at build time. The editor, database views, parsing and graph code move over. The old app stays in the repository until stage 2b reaches parity, then is removed.

### 5.2 Reading and writing

- The client reads only from local SQLite. Screens never wait on the network.
- Writes apply locally at once, then queue. The API server authorises, validates and applies each queued transaction. PowerSync does not authorise writes, so this is our job.
- A rejected change is removed locally and shown to the person with the reason and what they typed.
- Row-level security stays on as a second line of defence.

### 5.3 Conflicts

- Ordinary fields: the last change to reach the server wins, field by field.
- Ordering of lists and boards: fractional positions, so two moves don't renumber everything.
- Page text: Yjs. Updates are stored as append-only rows and synced like other data, then compacted by a server job. Live cursors use Supabase Realtime and simply disappear offline. **(my call:** one sync path instead of a separate collaboration server.)
- Rules that must hold (leave balance, locked timesheet, no dependency cycles) are checked by the server. An offline action is a request until accepted, and the interface says "pending".

### 5.4 Needs a connection

First sign-in, signup, billing and payments, approving leave or timesheets, issuing invoices, role changes and deactivation, AI answers and semantic search. Text search works offline.

### 5.5 Data isolation and permissions

- Every company-owned row carries `org_id`.
- Sync queries decide what reaches a device. The API decides what may change. Both are tested from the same list of cases.
- PowerSync limits each user to 1,000 sync buckets by default. Data is therefore partitioned by company, department, project and person, never by individual task or page.
- Nested departments and portfolios are flattened into membership tables on the server, so sync queries stay simple.
- Removing access deletes the local copy at the next sync. A device that stays offline keeps it until then, so sessions expire after 14 days without contact **(my call)**.

### 5.6 Roles

Company roles: admin, HR, finance, member, guest (contractor), client. "Manager" follows from being someone's line manager. "Project manager" is a permission an admin switches on; each project has one or more. A person can belong to more than one company.

### 5.7 AI

The server calls a configurable model endpoint for answers and embeddings. Retrieval is filtered by the asker's permissions **before** anything reaches the model. Each company can switch AI off, and is told which provider receives its data.

## 6. Product areas

- **Projects:** tasks, subtasks, custom statuses and workflows, priorities, dependencies, milestones, sprints, boards, lists, timeline, workload across projects, portfolios, automations (run on the server), budgets.
- **Knowledge:** pages with co-editing, databases with table, board, calendar and time views, files, graph, search, Ask, comments, mentions, notifications.
- **People:** departments and nested teams, line managers, leave types, balances with accrual and carry-over, holiday calendars, half days, multi-level approval. Balances are a ledger of entries, not a number that gets overwritten.
- **Time:** timers, manual entries, weekly timesheets with approval and locking, billable flag, attendance clock in and out. Device and server times are both stored, and large differences are flagged.
- **Money:** cost and billing rates with effective dates, budgets against actuals, invoices with manual tax lines, client portal with progress, timesheet approval and payment through Stripe Connect. The portal is online only **(my call)**.
- **Business:** tiered per-user subscriptions (Stripe Billing), manual invoicing for large customers, SAML, Google and Microsoft sign-on, Slack, Google and Outlook calendars, Jira and Asana importers, CSV, audit log, data export and deletion.

## 7. Stages

Each stage gets its own spec and plan, and must work end to end before the next starts.

1. **Foundation:** companies, people, departments, roles, audit log, sync, interface shell, Mac and web apps.
2. **Projects and knowledge**, in three parts built in this order:
   - **2a. Projects, first slice:** projects, tasks, board and list, comments, files, notifications, co-edited task descriptions. See [its spec](2026-12-26-stage-2a-projects-design.md).
   - **2b. Knowledge and AI:** current features moved over, page co-editing, AI.
   - **2c. Later project features:** milestones, dependencies and timeline, sprints, workload and portfolios, automations.
3. **Leave, time and attendance.**
4. **Money:** rates, budgets, invoicing, client portal.
5. **Launch:** billing, single sign-on, integrations, importers, signing, auto-update, hardening.

Pilot users can try stages as they finish. Public launch is after stage 5.

## 8. Hosting and cost

Supabase's free tier pauses inactive projects, has no automatic backups and no SAML. PowerSync's free tier is deactivated after a week idle and allows 50 concurrent clients. The API server and the AI model also need an always-on host. Develop locally and on free tiers; budget for paid plans before the first real company.

## 9. Risks

| Risk | Response |
|---|---|
| PowerSync's web SDK in Electron is unverified in its docs | First task of stage 1 proves it, before anything is built on it |
| PowerSync service licence not confirmed for commercial self-hosting | Read the licence before stage 1 ends; its cloud is the fallback |
| Browsers may refuse or clear local storage | Request persistent storage; show unsynced changes clearly |
| HR and pay data stored on devices | Sync only what the person may see; decide on local encryption in the stage 3 spec |
| The scope is that of several products | Strict stages; each usable alone |
| The repository is MIT-licensed, and its README points to a GitHub copy | Decide before launch whether a paid product should stay open. Code already released under MIT stays MIT |
| A small model may answer poorly | Test on realistic data before promising AI in sales material |
