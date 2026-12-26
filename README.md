<div align="center">

   <img src="./public/graphbrain-mark.svg" alt="graphbrain — a second brain that thinks in connections" width="760" />

**_Capture. Link. Query — privately._**

A second brain that thinks in connections. Capture, link, and query everything
you know, powered by a real knowledge graph and a local AI assistant that
never sends your data anywhere.

[![Version](https://img.shields.io/badge/version-0.1.0-B45309?style=flat-square)]()
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=20232A)](https://react.dev)
[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![Supabase](https://img.shields.io/badge/Supabase-3FCF8E?style=flat-square&logo=supabase&logoColor=white)](https://supabase.com)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![License](https://img.shields.io/badge/license-MIT-3B82F6?style=flat-square)](./LICENSE)

</div>

<br>

## Contents

- [Highlights](#highlights)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Desktop app](#desktop-app)
- [Testing](#testing)
- [The next version: people and departments, offline](#the-next-version-people-and-departments-offline)
- [Project structure](#project-structure)
- [License](#license)

## Highlights

- **Pages & blocks** — a fast, keyboard-driven rich-text editor built on
  [Tiptap](https://tiptap.dev): slash commands, callouts, toggles, task lists,
  and more.
- **Databases** — structured collections with four views — **Table, Kanban,
  Calendar, and Time** — plus a configurable schema editor.
- **Knowledge graph** — pages, blocks, files, and database rows are linked
  automatically through mentions, backlinks, and parent/child relationships.
- **Local AI Q&A** — semantic search and retrieval-augmented answers over your
  own workspace, streamed from [Ollama](https://ollama.com). Nothing leaves
  your device.
- **File import** — drop in PDFs, Word documents, and text/Markdown; content is
  extracted and woven into the graph for you.
- **Workspaces & collaboration** — multi-user workspaces with owner / editor /
  viewer roles, email invites, and row-level security enforced at the database.
- **Command palette** — instant ⌘K / Ctrl+K search across pages, databases, and
  files.
- **Native desktop app** — a macOS build ([Electron](https://www.electronjs.org))
  that wraps the same product, no browser required.

## How it works

Pages, databases, and files aren't stored side by side. In graphbrain, **every
page, block, file, and database row becomes a node** in one connected graph.

When you ask a question, graphbrain walks that graph:

```text
question ──▶ embed ──▶ pgvector search ──▶ traverse edges ──▶ local LLM ──▶ answer + citations
```

It embeds your question, retrieves the most relevant nodes, and answers using a
locally-running LLM — always citing the exact pages and rows it drew from.

> **Private by design.** Embeddings and answers are produced by
> [Ollama](https://ollama.com) on your own machine. Your pages, questions, and
> files never travel to a third party, and row-level security keeps every
> multi-user workspace cleanly separated.

## Tech stack

| Layer          | Technology                                                            |
| -------------- | -------------------------------------------------------------------- |
| **Framework**  | [Next.js 16](https://nextjs.org) (App Router) · React 19 · TypeScript |
| **Database**   | [Supabase](https://supabase.com) — Postgres, Auth, Storage, RLS       |
| **Vector search** | [pgvector](https://github.com/pgvector/pgvector) — embedding-based retrieval |
| **Local AI**   | [Ollama](https://ollama.com) — `nomic-embed-text` embeddings + chat    |
| **Editor**     | [Tiptap](https://tiptap.dev)                                          |
| **Styling**    | Tailwind CSS 4 · [shadcn/ui](https://ui.shadcn.com)                  |
| **Desktop**    | [Electron](https://www.electronjs.org) + electron-builder             |
| **Testing**    | [Vitest](https://vitest.dev) · [Playwright](https://playwright.dev)   |

## Quick start

### Prerequisites

- **Node.js 20** or later
- A [Supabase](https://supabase.com) project (the free tier is enough)
- [Ollama](https://ollama.com) installed locally, with an embedding model
  pulled — this powers the graph and the Ask features:

  ```bash
  ollama pull nomic-embed-text
  ```

  For Ask, keep a local chat model available in Ollama as well (the app ships
  configured for a local Gemma model).

### Setup

1. **Clone and install dependencies**

   ```bash
   git clone https://github.com/Abubakarjutt/graphbrain.git
   cd graphbrain
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env.local` and fill in your Supabase project's URL
   and publishable (anon) key:

   ```bash
   cp .env.example .env.local
   ```

   ```env
   NEXT_PUBLIC_SUPABASE_URL=your_supabase_project_url
   NEXT_PUBLIC_SUPABASE_ANON_KEY=your_supabase_publishable_key
   ```

   Optionally, set `OLLAMA_URL` if Ollama isn't running on the default
   `http://localhost:11434`.

3. **Apply the database schema**

   Push the migrations in `supabase/migrations/` to your Supabase project with
   the [Supabase CLI](https://supabase.com/docs/guides/cli):

   ```bash
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push --db-url <your-postgres-connection-string>
   ```

4. **Run the app**

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000).

## Desktop app

graphbrain also ships as a native macOS app.

```bash
npm run electron:dev     # run the desktop shell against your local dev server
npm run build:desktop    # produce a distributable .dmg in release/
```

The desktop build bakes in the Supabase backend configured in `.env.local` at
build time — end users never configure a backend or touch a terminal.

## Testing

```bash
npm test           # unit & integration tests (Vitest)
npm run test:e2e   # end-to-end tests (Playwright)
npm run lint       # ESLint
```

## The next version: people and departments, offline

`apps/` and `packages/` hold a new Mac and web app that will replace the one above. Stage 1 has companies, people, departments and roles. Everything is read from a database on the device, so it works offline, and changes upload later.

| Folder | What it is |
| --- | --- |
| `apps/client` | The web app: React and Vite, installable, with [PowerSync](https://www.powersync.com) for the local database |
| `apps/desktop` | The Mac app: Electron around the built client |
| `apps/server` | The API: applies queued changes, sends invitations, changes roles |
| `packages/domain`, `packages/ui` | Shared rules and permissions, and the design system |

More: [the spec](docs/superpowers/specs/2026-12-25-stage-1-foundation-design.md), and [test results, hosting and checks by hand](docs/superpowers/notes/stage-1-proofs.md).

### Two local stacks

Both run in Docker, at the same time if you like.

| | Main stack | Test stack |
| --- | --- | --- |
| Folder | `supabase/`, `infra/powersync/` | `infra/test-stack/` |
| Ports | 543xx, PowerSync on 8080 | 553xx |
| Data | Of the app above. Keep it | Throwaway |
| Start | `supabase start` | `npm run stack:start -w @graphbrain/server` |
| Stop | `supabase stop` | `npm run stack:stop -w @graphbrain/server`, which **deletes its data** |

**Develop and test the new apps against the test stack only.** The tests refuse the main one. Never run `supabase db reset` on the main stack: it deletes everything in it. Run `stack:start` again after changing a migration or `infra/powersync/sync-streams.yaml`. The PowerSync service of the main stack, `infra/powersync/docker-compose.yml`, reads the same streams, but nothing tests it. It needs `alter role powersync_role password 'powersync_local'` in that database once, and a restart after a change of the streams.

### Run it

You need Docker and the [Supabase CLI](https://supabase.com/docs/guides/cli). The examples hold the addresses of the test stack and no real secrets.

```bash
npm install
npm run stack:start -w @graphbrain/server
cp -n apps/server/.env.example apps/server/.env
cp -n apps/client/.env.example apps/client/.env

npm run dev -w @graphbrain/server    # the API, on http://localhost:8787
npm run dev -w @graphbrain/client    # the web app, on http://localhost:5173
npm start -w @graphbrain/desktop     # or the Mac app
```

Create an account on the sign-up page. Emails, such as invitations, go to <http://127.0.0.1:55324> and nowhere else.

The dev server has no service worker, so the web app does not start offline there. For that, run `npm run build -w @graphbrain/client` and then `npm run preview -w @graphbrain/client`, also on port 5173.

`npm run dist -w @graphbrain/desktop` packages the Mac app, without a developer signature, in `apps/desktop/release/`. The addresses in `apps/client/.env` are built in. macOS sends `graphbrain://` links to it once it has been opened.

### Test it

```bash
npm run lint:workspaces
npm run typecheck --workspaces
npm test --workspaces                          # the server's need the test stack
npm run test:browser -w @graphbrain/ui
npm run test:browser -w @graphbrain/client     # test stack; Chromium, WebKit, Firefox
npm run test:app -w @graphbrain/desktop        # test stack; packages the Mac app first
```

The browser tests need `npx playwright install chromium webkit firefox` once.

### Before real companies use it

- **Redirect addresses:** allow the web app's `/auth/callback` and `graphbrain://auth/callback` in the hosted Supabase project.
- **Confirm email:** switch it on there. Without it anybody can sign up with somebody else's address and accept their invitations.
- **JWT signing keys:** use asymmetric ones. The API and PowerSync check tokens with the public key.
- **`powersync_role`:** the migration creates it without a password. Set a strong one for each database, and keep it like the owner's: replication lets the role read every change.
- **Hosting:** the web server must send the files byte for byte, or no update installs. [The other requirements](docs/superpowers/notes/stage-1-proofs.md#hosting-the-web-app) are in the notes.
- **Mac app:** sign and notarize it, and decide on its file name. `Graphbrain.app` replaces the old `GraphBrain.app` in Applications.
- **Safari, its Dock app and a normal Firefox** are not tested yet: [steps](docs/superpowers/notes/stage-1-proofs.md#to-check-by-hand-safari).
- **Invitations** have no rate limit yet.

## Project structure

```text
graphbrain/
├─ src/
│  ├─ app/                Next.js App Router routes
│  │  ├─ (app)/           Workspace, pages, databases, Ask, and settings
│  │  ├─ (auth)/          Login, signup, and email invites
│  │  └─ api/query/ask    Streaming retrieval-augmented endpoint
│  ├─ components/
│  │  ├─ editor/          Block editor, slash menu, callouts, toggles
│  │  ├─ database/        Table, Kanban, Calendar, and Time views
│  │  ├─ query/           Command palette (⌘K) and Ask UI
│  │  ├─ files/           File upload, extraction, and preview
│  │  ├─ layout/          App shell, sidebar, and navigation
│  │  └─ auth/            Auth screens and animated graph backdrop
│  └─ lib/
│     ├─ actions/         Server actions (workspaces, pages, databases, files, todos)
│     ├─ graph/           Graph construction, embeddings, and retrieval
│     ├─ parsing/         PDF / DOCX / HTML / text → Markdown
│     ├─ hooks/           Client hooks (streaming Ask)
│     └─ supabase/        Supabase client setup
├─ supabase/migrations/   Schema, RLS policies, and RPCs
├─ electron/              Desktop app entry point and packaging config
├─ e2e/                   Playwright end-to-end tests
├─ apps/, packages/       The next version, see above
├─ infra/                 PowerSync service, and the test stack of the next version
└─ scripts/               Notion import and embedding-backfill utilities
```

## License

[MIT](./LICENSE) © 2026 Muhammad Abubakar
