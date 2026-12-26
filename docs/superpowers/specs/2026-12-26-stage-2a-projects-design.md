# Stage 2a: Projects, first slice

**Date:** 2026-12-26
**Status:** Draft, awaiting review
**Parent:** [Overall design](2026-12-25-graphbrain-platform-design.md)
**Builds on:** [Stage 1: Foundation](2026-12-25-stage-1-foundation-design.md)

Entries marked **(my call)** were not discussed. Check those first.

## 1. Outcome

A project manager creates a project, adds people and hands out work. Members see the whole project, do their tasks, break them down, discuss them and are told when something needs them. All of it works offline, in the Mac app and a browser, and two people can write in one task description at the same time.

Why: project management is the centre of the product, and later stages (leave, time, money) attach to tasks and projects.

## 2. Scope

**In:** projects and their members, tasks and subtasks, per-project statuses and labels, board, list and "My tasks", comments and @mentions, file attachments, co-edited descriptions, task history, in-app inbox, desktop alerts, email for unread items, archiving, permanent deletion, a 30-day task bin.

**Later:** knowledge and AI (next, stage 2b). After that: milestones, dependencies and timeline, sprints, workload and portfolios, automations (stage 2c). Also later: custom fields, templates, search, transition rules.

**Anti-goals:** someone seeing a project they aren't in; losing something a person typed, including offline; a click that waits for the network.

The old Next app stays untouched.

## 3. Proofs before building

Throwaway spikes. If one fails, stop and revise this design.

1. Rich text (Tiptap) co-edited through Yjs update rows: concurrent deletions and formatting, several accounts, and compaction while one device is offline with unsent edits. Stage 1 proved only plain-text insertions.
2. Sync at scale: 300 people, 200 projects, 20,000 tasks. A member of 50 projects stays within PowerSync's limits and syncs first in under 30 seconds.
3. On-demand streams: a device subscribes to one project it may read but is not a member of, and receives nothing for one it may not read.
4. System alerts from the unsigned, packaged Mac app and from Chrome, Safari and Firefox.

## 4. Who can do what

"Project manager" is a permission an admin switches on for a person, on top of their company role. Admins have it implicitly. A project has one or more managers, and each must hold the permission.

| Action | Admin | Manager of this project | Project member (guests too) | Not in the project |
|---|---|---|---|---|
| See the project and everything in it | yes | yes | yes | no |
| Create a project | yes | with the permission | no | with the permission |
| Change project settings, members, managers, statuses, labels | yes | yes | no | no |
| Archive and restore a project | yes | yes | no | no |
| Delete a project permanently | yes | no | no | no |
| Create a task | yes | yes | yes, unassigned or for themselves | no |
| Change any task, assign anyone | yes | yes | no | no |
| Comment, @mention | yes | yes | yes | no |
| Delete any comment | yes | yes | own only | no |
| Delete a task | yes | yes | own untouched task only | no |
| Restore from the bin | yes | yes | no | no |

Admins see and manage every project without being a member. HR and finance get nothing extra.

A **member** can also:

- **Change tasks assigned to them:** title, description, status, priority, due date, labels, order on the board. They cannot reassign or unassign them.
- **Pick up** an unassigned task.
- **Break down** a task assigned to them: add subtasks, give them to anyone on the project, and edit or reassign those subtasks. The subtask's assignee changes only that subtask.
- **Edit the title and description** of a task they created while it is unassigned.
- **Delete** a task they created that is untouched: no comments, files or subtasks from anyone else, and not assigned to anyone else.
- **Attach files** to any task in the project, and remove their own **(my call)**.

## 5. Rules

**Projects**
- A project starts blank with the statuses To do (not started), In progress, In review (both in progress) and Done (finished).
- Whoever creates it is its first manager.
- An edit that would leave a project without a manager is refused. If deactivation or loss of the permission causes it, the change goes through and admins are told **(my call)**.
- Archived projects are read-only, leave the sidebar and "My tasks", and remain readable by their members.
- Permanent deletion is online only and asks the admin to type the project's name.

**Statuses and labels**
- Each status is marked not started, in progress or finished. Any status can change to any other.
- A project keeps at least one not-started and one finished status **(my call)**.
- Deleting a status asks which status its tasks move to.

**Tasks**
- One assignee, who must be on the project. Subtasks go one level deep and have the same fields.
- Priority is none, low, medium, high or urgent **(my call)**. Due date is a date without a time **(my call)**.
- Finishing a task does not finish its subtasks, or the other way round **(my call)**.
- Each task gets a short number such as `WEB-12`, from a key chosen per project. The server assigns it on first sync; until then the task shows none **(my call)**. Keys are unique in a company: if one chosen offline is taken, the server adds a digit rather than refusing the project.
- Deleting a task moves it and its subtasks to the project bin for 30 days.

**Leaving a project**
- On removal from a project, or deactivation, the person's unfinished tasks and subtasks become unassigned and the managers are notified.
- Finished tasks and comments keep their name.

**Guests**
- They see only the projects they are in, and the people in those projects.

## 6. Offline and conflicts

- Everything in section 4 works offline except: granting the manager permission, permanent deletion, and downloading a file not yet on the device.
- Ordinary fields: the last change to reach the server wins, field by field. Task history shows both.
- Board and list order use fractional positions.
- A refused change (say the task was reassigned while you were offline) is shown with its reason and what was typed, including description text, with a copy button.
- Comments edited offline follow the same rule.

## 7. Descriptions and comments

- Descriptions are rich text: headings, lists, checkboxes, links, code. Comments use the same editor without co-editing **(my call)**.
- Descriptions are co-edited through Yjs. Updates are batched and stored as append-only rows that sync like other data; a server job compacts them.
- Live cursors are not in this slice **(my call)**. Edits appear as they sync.
- Only people who can edit the task can write in its description.

## 8. Attachments

- Up to 50 MB a file. The Supabase free plan allows that much per file and 1 GB in total.
- A private bucket; only people who can see the project can read its files.
- A file added offline is kept on the device and uploaded later, shown as pending.
- A file is available offline once it has been opened on that device.

## 9. Notifications

| Event | Who is told |
|---|---|
| Task or subtask assigned to you | you |
| @mention in a comment or description | the person mentioned, who must be on the project |
| Comment on a task | its assignee, creator and earlier commenters |
| Status changed by someone else | assignee and creator **(my call)** |
| Added to a project | the person added |
| Tasks unassigned by someone's removal | the project's managers |
| Project left without a manager | admins |

Nobody is told about their own actions.

- **Inbox:** in the app, with unread count, mark read, and a link to the task.
- **System alerts:** shown by the Mac app and browser while running.
- **Email:** items still unread after about 30 minutes go out as one summary per person, with task titles and links but no comment text **(my call)**. Each person can switch it off.
- The server creates notifications, so offline actions notify once they sync.

Email needs a sending service and a verified domain before launch. In development it goes to the local mail catcher.

## 10. Data model

All ids are UUIDs made on the client. Every table has `org_id`, and every table below a project also has `project_id`, so that access and sync are decided by project alone.

| Table | Holds |
|---|---|
| `projects` | name, key, colour, archived_at, created_by |
| `project_members` | project, membership, role (`manager`, `member`) |
| `project_statuses` | name, category, colour, position |
| `project_labels`, `task_labels` | name and colour; which task has which |
| `tasks` | parent task, number, title, status, priority, due date, assignee, position, created_by, completed_at, deleted_at |
| `task_updates` | Yjs updates of one description |
| `comments` | task, author, content, mentions, edited_at, deleted_at |
| `attachments` | task, uploader, name, size, type, storage path |
| `task_events` | who changed which field from what to what, written by the server |
| `notifications` | recipient, type, project, task, actor, read_at, emailed_at |

`memberships` gains `can_manage_projects`. `profiles` gains `email_notifications`.

## 11. Sync and permissions

**Approaches considered** for admins, who may see every project, while PowerSync allows 1,000 buckets per user:

| Approach | For | Against |
|---|---|---|
| **A. Members sync their projects; admins also get the list of all projects, and a project's content when they open it** (my pick) | Stays within limits at any company size | An admin has a project they are not in offline only if they opened it recently |
| B. Sync every project to admins | Simplest, fully offline | Large companies exceed the limit, and admin devices hold everything |
| C. Admins must join a project to see inside | No special case | Contradicts "admins see all projects" |

Streams:

- **Project:** for each unarchived project I am a member of: its statuses, labels, tasks, description updates, comments, attachment records, history and members. One bucket per project.
- **Project list:** my projects; for admins, all of the company's.
- **On demand:** one project by id, if the server-side query says I may read it. Used for admins and archived projects, and kept for 7 days **(my call)**.
- **Guest people:** the people in my projects.
- **Mine:** my notifications from the last 90 days **(my call)**. History older than 90 days is also loaded only on demand **(my call)**.

The write API has a handler per table, using rules in `packages/domain`. Row-level security stays as a second line. Creating and editing go through `POST /sync/transactions`. The manager permission and permanent deletion are online-only endpoints. The client schema version goes to 2.

Server jobs: compact description updates, email unread notifications, empty the bin after 30 days.

## 12. Interface

```
┌──────────────┬────────────────────────────────────────────┬──────────────────┐
│ Company ▾    │ Website   [Board|List]  [Filter]  [+ Task] │ WEB-12           │
│ ⌘K           │────────────────────────────────────────────│ Fix login error  │
│ Inbox     3  │ To do      In progress  In review   Done   │ Status  Assignee │
│ My tasks     │ ┌───────┐  ┌───────┐    ┌───────┐          │ Due     Priority │
│ PROJECTS     │ │WEB-14 │  │WEB-12 │    │WEB-9  │          │ Description…     │
│  Website     │ │ ●● SK │  │ 2/3 AR│    │       │          │ Subtasks 2/3     │
│  Mobile   +  │ └───────┘  └───────┘    └───────┘          │ Files            │
│ People …     │                                            │ Comments         │
└──────────────┴────────────────────────────────────────────┴──────────────────┘
```

- **Screens:** board, list, task panel, My tasks, Inbox, new project, project settings (members, statuses, labels, archive), project bin, all projects (including archived).
- **My tasks:** unfinished tasks and subtasks assigned to me in this company, grouped as overdue, today, this week, later and no date.
- **Filters:** assignee, status, priority, label, due date.
- **Keyboard:** `C` new task; in a focused task `A` assign, `S` status, `P` priority; arrows and Enter; Esc closes the panel. Every shortcut has a visible control. ⌘K also finds projects.
- Controls a person may not use are disabled and say why.
- Same visual language and accessibility bar as stage 1. Board, list and task panel get a mockup for approval before they are built.

## 13. Errors and edge cases

| Case | Behaviour |
|---|---|
| Assigned to someone removed meanwhile | Refused; the task keeps its previous assignee |
| Task changed while another device deleted it | The change is refused and shown; restoring is possible |
| Status deleted while another device moved a task to it | The move is refused and shown |
| Project archived while someone has unsent changes | Refused and shown, with what they typed |
| Removed from a project | Its data leaves the device at next sync |
| Upload fails or the file is too large | Said at once if possible; otherwise listed with unsent changes |
| Email service down | Retried later; the inbox is unaffected |

## 14. Testing

As in stage 1: rules in `packages/domain`; every cell of the table in section 4 checked through both the write API and the sync streams; cross-company and cross-project cases for each table; two-device offline, conflict and co-editing tests; end to end in browsers and the packaged Mac app. Never against the main local database.

## 15. Done when

- The outcome in section 1 works in the Mac app and in Chrome, Safari and Firefox.
- With the network off, a member can create, change, comment and write descriptions, and it all arrives after reconnect.
- Tests find no way to read or change a project one is not in.
- With the data of proof 2, a board of 500 tasks and "My tasks" open in under 200 ms **(my call)**.

## 16. Left to the implementation plan

Drag-and-drop and editor libraries, file layout, compaction schedule, batching intervals, migration order.
