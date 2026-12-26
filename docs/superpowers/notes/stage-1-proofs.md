# Stage 1 proofs

## Proof 1 and 2: PowerSync in Electron and browsers (2026-12-25)

**Result: every automated case passed. Two parts of the gate are still open: real Safari has not been tested, and as an installed app only Chrome has been tested.**

Playwright's WebKit is a WebKit build, not Safari. Its pass is a good sign, not proof. Playwright's Firefox is also a patched build of Firefox.

### Versions

| Part | Version |
|---|---|
| `@powersync/web` / `common` / `shared-internals` | 2.7.2 / 2.5.1 / 1.6.1 |
| `@journeyapps/wa-sqlite` | 2.0.11 |
| `@supabase/supabase-js` | 2.121.0 |
| PowerSync service | `journeyapps/powersync-service:1.32.4` (`sha256:4b6ea04c510a…`), Postgres bucket storage |
| Supabase CLI / Postgres | 2.110.0 / 17.6 |
| Electron | 45.8.2 (Chromium 156). The old app uses Electron 33, which was not tested |
| Google Chrome (installed app) | 159.0.8154.113 |
| Playwright | 1.66.1: Chromium 161.0.8219.4, Firefox 162.0.1, WebKit 27.2 |
| Vite / vite-plugin-pwa | 8.4.6 / 2.0.0 |
| macOS | 27.3.1, Apple silicon |

### What each case does

"Offline" means the PowerSync and Supabase gateway containers were stopped. For browsers the static web server was killed too, so pages could only load from the service worker. The scripts check that nothing answers before going on. Row text is unique to each run.

1. **Online:** sign in, receive own row, do not receive another owner's row.
2. **Offline write:** write a row with the backend down.
3. **Offline restart:** quit the whole app or browser, reopen, row still there, and exactly one row waiting to upload.
4. **Offline reload:** write again after an offline start, then reload 10 times. Both rows still there and waiting to upload.
5. **Crash (Electron only):** kill the process right after a write, reopen, row still there.
6. **Second offline restart:** every offline row still waiting to upload.
7. **Reconnect, up:** all offline rows reach Postgres and the upload queue empties.
8. **Reconnect, down:** a row inserted in Postgres appears in the app.

### Results

| Platform | `auto` (`SimpleOpfsVFS`) | `OPFSCoopSyncVFS` | `IDBBatchAtomicVFS` |
|---|---|---|---|
| Electron, `app://` | Pass, 1 to 8 | Pass, 1 to 8 | Pass, 1 to 8 |
| Google Chrome | Pass | Pass | Not run |
| Playwright Chromium | Pass | Pass | Not run |
| Playwright Firefox | Pass | Pass | Pass |
| Playwright WebKit (not Safari) | Pass | Pass | Pass |
| Safari | **Not tested** | **Not tested** | **Not tested** |

Browser rows cover every case except 5. The browsers were also run at the plain address, with no VFS named, as an installed app opens: WebKit chose `OPFSCoopSyncVFS`, the others `auto`, and all passed. Output from the last full run is in `spikes/powersync/results/`.

- **Control:** the same script with `InMemoryVFS` in Chromium must fail cases 3, 4 and 6, and does.
- **WebKit reloads:** 100 offline reloads passed with both `auto` and `OPFSCoopSyncVFS`. This targets a [known Safari bug](https://bugs.webkit.org/show_bug.cgi?id=316904) in which the database can fail to open after a reload.

### As an installed web app

| Browser | Result |
|---|---|
| Google Chrome | **Pass.** Installed, then opened in its own window with the backend and web server stopped. Rows written before and after opening survived 10 reloads and a second restart, then synced both ways |
| Safari (Dock app) | **Open.** Playwright cannot drive Safari or its Dock apps, so this needs the hand check below |
| Firefox | **Not possible on a Mac without an extension**, according to [MDN](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Installing). Tested in a tab only |

### VFS choice

| Platform | Use | Why |
|---|---|---|
| Electron, Chrome, Firefox | `auto` | PowerSync's recommendation for new apps; passed |
| Safari | `OPFSCoopSyncVFS` | PowerSync recommends it for Safari until the bug above is fixed; confirm by hand |

`auto` falls back to memory, which loses data on close, when OPFS is unavailable (private browsing, for example). The app should detect this and warn.

### Setup that mattered

- Electron registers `app` as a privileged scheme (`standard`, `secure`, `supportFetchAPI`, `corsEnabled`, `stream`). No dev server or local web server is needed. PowerSync's own Electron demo uses a local web server instead.
- The Electron run used a sandboxed window and a content security policy with `script-src 'self' 'wasm-unsafe-eval'` and `worker-src 'self' blob:`.
- Vite needs `optimizeDeps.exclude: ['@powersync/web']` and `worker.format: 'es'`. The service worker's file size limit must be raised above 2 MiB for the WASM files.
- Playwright's Firefox would not start under this Mac's real home folder ("Could not find profile folder"), before any page loaded. The script gives it a throwaway home folder. This is a test-tool problem, not a PowerSync one.

### Found later, while building the client

- **WebKit delays small updates over HTTP.** It holds back a short streamed response until more follows, here until the service's keepalive after 20 seconds: a first sync of a few rows took 18 to 20 seconds, over WebSocket 0.1. The client uses `connectionMethod: 'web-socket'` on WebKit. Measured in Playwright's WebKit 26.5, not in Safari.
- **Private windows in WebKit have no OPFS**, so the database does not open there.
- **Playwright's WebKit shares one OPFS between profiles**, also temporary ones. Tests must delete their own files and search for unique text.

- **Firefox keeps the HTTP sync stream of a closed page open when a service worker is present.** After about five page loads the browser's six connections to the sync service were used up, and uploads no longer completed. Without the service worker it did not happen. The client uses `web-socket` on Firefox too. Measured in Playwright's Firefox 153, over HTTP/1.1.
- **A WebSocket that a browser cannot open leaves `downloadError` undefined** in the SDK's status. The client therefore also counts an ended attempt as offline.
- **Two versions of the SDK's worker cannot share one database.** With a tab of each open, Playwright's Firefox did not open the database in the new one, and Chromium's stayed at "Syncing". So all tabs change version together.

### Hosting the web app

`apps/client/dist` has its own service worker (`apps/client/src/worker/sw.ts`, written by `build/serviceWorker.ts`), with no library. The web server must:

- serve the files byte for byte, because the worker checks each against its hash. A host that rewrites HTML or scripts stops all updates;
- answer `/` without a redirect, unknown pages with `index.html`, and unknown files under `/assets/` with 404;
- not let `/sw.js`, `/` or `/index.html` be cached for long by a CDN;
- never let errors be cached. Only files under `/assets/` that exist may get `immutable`;
- serve `/index.html` itself, or redirect it to `/`: a client that is too old to sync looks there for a newer version;
- use HTTPS (or `localhost`).

**Order of a release:** upload `/assets/` first, then the other files, and `sw.js` last. Browsers look at `sw.js` to notice a version, and then need all of its files. Keep the assets of earlier releases for a while.

**Emergency:** a release that fails while the app loads is replaced by the next one, because a small entry (`src/main.ts`) looks for updates by itself. If that entry or the service worker is broken, publish `apps/client/emergency/sw.js` as `/sw.js`. It drops the stored files and reloads open tabs from the web server. Local databases that are stored stay, with the changes that wait for upload. The reload does not ask, so what is typed and not saved is lost, and tabs whose database is only in memory (`memory_only`) also lose the changes that are not uploaded. The app does not start offline until the real `sw.js` is back. `offline.spec.ts` tests it.

### The Mac app

`apps/desktop`, with Electron 45.8.2 and electron-builder 26.18.0. `npm run dist -w @graphbrain/desktop` writes an unsigned `apps/desktop/release/mac-arm64/Graphbrain.app`. The addresses of the servers come from `apps/client/.env` and are built in, also into its content security policy. The build stops when one is missing.

`npm run test:app -w @graphbrain/desktop` packages the app for the test stack and drives it with Playwright. That build differs in its addresses, and in the fuse `nodeCliInspect` and the debugging port, which Playwright needs. The normal build quits at once when it is started with a debugging port. The tests start it with `--use-mock-keychain`, so they never touch the Keychain, and take it off the list of apps that open `graphbrain://` links afterwards.

- **The signature is ad hoc**, with no identity. Apple silicon runs nothing without one, and setting the fuses breaks the one that Electron comes with.
- **macOS registers `graphbrain://` when the app is first opened.** To undo that: `lsregister -u <path of the app>`.
- **Data is in** `~/Library/Application Support/com.graphbrain.app`, apart from the old app's `graphbrain`.
- **A link never acts by itself.** The app asks first, and finishes a sign-in only if it asked for that link and nobody else is signed in.

**Before a release:** sign with a Developer ID and notarize, add a dmg and updates, and allow `graphbrain://auth/callback` as a redirect address in the hosted Supabase project. Then check by hand what the tests replace: that the Keychain keeps the sign-in after a restart and an update, and that a link in an email opens the app. The signed name must stay the same, or macOS asks for the Keychain again.

### To check by hand: Safari

This takes about 10 minutes on a Mac with macOS 14 or later. Do the setup in "Run it again" first, up to and including `npx vite build`. Then open Terminal in the `spikes/powersync` folder.

**Set up**

1. In Terminal, run `node scripts/serve.mjs`. Leave this window open. It is the web server.
2. In Safari, open `http://localhost:4173`. "Storage" should say `OPFSCoopSyncVFS`.
3. Choose File > Add to Dock, then Add. Close the Safari window.
4. Open the new app from the Dock. "Storage" should again say `OPFSCoopSyncVFS`.
5. Press **Sign in**. Leave the email and password as they are; this creates the test account. Wait until the page says "Sync service: connected" and "Saved for offline use: yes". Do this in the Dock app even if you signed in from Safari, because the two do not share storage.

**Go offline**

6. In the Terminal window running the web server, press Control-C. Then run:
   `docker stop graphbrain-powersync-powersync-1 supabase_kong_graphbrain`
7. In the Dock app, wait for "Sync service: not connected". Type `offline row` and press **Add row**. "Rows waiting to upload" should say 1.
8. Quit the app with Command-Q and open it again from the Dock. **Pass:** the page opens, says "ready", and shows `offline row` with 1 row waiting.
9. Reload with Command-R 20 times. **Pass:** it says "ready" and shows the row every time. **Fail:** any "failed" message or a missing row. Write down the message.

**Go back online**

10. In Terminal, run:
    `docker start graphbrain-powersync-powersync-1 supabase_kong_graphbrain`
    then `node scripts/serve.mjs`.
11. Within a minute the page should say "connected" and 0 rows waiting. In a second Terminal window, run:
    `docker exec supabase_db_graphbrain psql -U postgres -c "select body from spike_items"`
    **Pass:** the list includes `offline row`.
12. Run:
    `docker exec supabase_db_graphbrain psql -U postgres -c "insert into spike_items select gen_random_uuid(), id, 'from postgres' from auth.users where email = 'hand-check@example.com'"`
    **Pass:** `from postgres` appears in the app without a reload.

To try the other storage, choose `auto` under "Storage" in the Dock app while online. The page reopens with an empty database and fetches the rows again. Repeat from step 6. A failure with `auto` alone would not block the plan, since `OPFSCoopSyncVFS` is the choice for Safari.

Steps 5 to 12 were rehearsed with the same buttons in Playwright's WebKit, in a tab and without the 20 reloads. Finish within an hour of signing in, as the sign-in token then expires.

Also worth one pass, in a tab, in a normal Firefox release.

### Not covered

- iPhone and iPad, where web apps are installed from the Share menu.
- A signed Electron build, Windows or Linux. A packaged, unsigned one (`asar`) is now tested in `apps/desktop/e2e`.
- Several windows or tabs writing at once, and starting offline after the sign-in token has expired. Both are now tested in `apps/client/e2e` (Playwright's Chromium and WebKit).
- Browsers clearing stored data, large databases, and conflicting edits.

### Run it again

```sh
supabase start
docker exec -i supabase_db_graphbrain psql -U postgres -d postgres < spikes/powersync/setup.sql
docker compose -f infra/powersync/docker-compose.yml up -d
cd spikes/powersync
npm install && npx playwright install chromium firefox webkit
cp .env.example .env      # then add the publishable key from `supabase status`
npx vite build
./scripts/all.sh     # everything, about 5 minutes; opens Electron and Chrome windows
```

`all.sh` saves its output in `results/` and exits with an error if any run fails. For one run: `node scripts/prove.mjs electron auto`, or `node scripts/install-chrome.mjs`. These scripts empty the `spike_items` table, so do not run them during a hand check.

`setup.sql` is applied directly to the local database and is not a migration. `supabase db reset` removes the table, so run it again afterwards.

## Proof 3: offline text merging with Yjs (2026-12-25)

**Result: passed. Two clients that edited the same text offline ended with identical text containing every insertion.** This does not close the open Safari item above; WebKit here is Playwright's build.

`spike_updates(id, doc_id, owner_id, data)` holds base64 Yjs (13.6.33) updates. `owner_id` is extra to the plan, for row security and the sync stream. `authenticated` may select and insert only; update and delete are refused. The upload retries with `ignoreDuplicates`, because a plain upsert needs update rights.

`node scripts/converge.mjs <browserA> <browserB>`, run as Chromium + Chromium and Chromium + WebKit:

1. Both clients sync the seed `The quick brown fox.`
2. The PowerSync, Supabase gateway and web server processes are stopped. Both clients insert at index 4, and each inserts once more elsewhere. Both reload, so the edits come back from disk. Neither has the other's text and Postgres has only the seed.
3. Back online, both local databases give `[start by A] The very-…-A very-…-B quick brown fox. [end by B]`, with no duplicates. Rebuilding from the Postgres rows gives the same.

**Control:** the same edits to a plain text column (no Yjs) also converge, but A's two insertions are lost, and the same check catches it. So PowerSync alone is last-write-wins here; the merge comes from Yjs.

This was one account on two devices with insertions only. Concurrent deletions, rich text, several users and compaction during offline edits were not tested.

### Update log size after 1,000 keystrokes

Prose typed at the end of the text, every 20th key a backspace (900 characters left), in real time in Chromium, synced, then measured in Postgres. Batching merges the updates of each 500 ms into one row.

| | Rows | Yjs bytes | base64 characters | Postgres row bytes |
|---|---|---|---|---|
| One row per keystroke | 1,000 | 19,287 | 26,888 | 99,885 |
| Every 500 ms, 5 keys a second | 400 | 13,761 | 18,720 | 47,917 |
| Every 500 ms, 10 keys a second | 200 | 11,788 | 15,788 | 30,388 |

- All rows merged into one update: 9,531 bytes. A snapshot of the document (`encodeStateAsUpdate`): 1,946 bytes.
- "Row bytes" is `sum(pg_column_size(row))`. Indexes, page overhead, PowerSync's bucket storage and the client's local copy come on top and were not measured.
- **For stage 2:** batch, and compact. Each row costs about 80 bytes beyond its data. Keep one `Y.Doc` per open page, and flush the batch when the page is hidden or closed (the spike does not).

Run it: `node scripts/size.mjs 5` (about 4 minutes) or `10`. Re-apply `setup.sql` and restart the PowerSync container after pulling these changes.

## Proof 4: PowerSync licence (read 2026-12-25)

**Finding: the service version we run, 1.32.4, is Apache License 2.0. Its text has no restriction on self-hosting it inside a paid product.** This is a reading of the licence, not legal advice.

- Source: [LICENSE at v1.32.4](https://github.com/powersync-ja/powersync-service/blob/v1.32.4/LICENSE), identical to `main` on this date. All 25 `LICENSE` files in the repository at that tag are Apache 2.0, and the Docker image is labelled `Apache-2.0`.
- Section 2 grants "a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the Work". Section 3 grants a patent licence to "make, have made, use, offer to sell, sell, import" it, which ends if you bring a patent claim over the Work.
- Conditions: section 4 applies when you **distribute** copies (include the licence, mark changed files, keep notices). Section 6 grants no trademark rights.
- **Do not go below 1.28.0.** Releases up to 1.27.2 are under the Functional Source License (FSL-1.1-ALv2), which forbids competing commercial use. The change was [commit 574ddbd6](https://github.com/powersync-ja/powersync-service/commit/574ddbd6), 3 November 2026; 1.28.0 is the first tagged release checked that carries Apache 2.0. PowerSync's [licensing terms](https://www.powersync.com/legal/licensing-terms) say the same: "The PowerSync Service in the Open Edition is open source under the Apache 2.0 license." Older blog posts still describe FSL.
- Client side: `@powersync/web`, `common`, `shared-internals` and the [SQLite core](https://github.com/powersync-ja/powersync-sqlite-core) are Apache 2.0; `@journeyapps/wa-sqlite` and `yjs` are MIT.

**For a lawyer to check**

1. That Apache 2.0 covers our use, including the patent termination clause.
2. Notices to ship with the desktop and web apps, which do distribute the client libraries (Apache 2.0 and MIT).
3. If we ever hand the service to customers (on-premises), what to include: we saw no `LICENSE` file in the image's `/app` folder.
4. The service image's third-party dependencies, which were not audited.
5. Enterprise-only features and PowerSync Cloud are under a separate commercial agreement. We use neither.
