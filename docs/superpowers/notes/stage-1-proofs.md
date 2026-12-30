# Stage 1 proofs

The code of the proofs was in `spikes/`, which was deleted when stage 1 was finished. It is in git: `git show 015ee7b:spikes/powersync/scripts/prove.mjs`, or `git checkout 015ee7b -- spikes` for all of it. The streams that it used were in `infra/powersync/sync-config.yaml` at the same commit. What became of it is tested in `apps/*/e2e` and `apps/server/test`, see "Acceptance" at the end.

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

Browser rows cover every case except 5. The browsers were also run at the plain address, with no VFS named, as an installed app opens: WebKit chose `OPFSCoopSyncVFS`, the others `auto`, and all passed. Output from the last full run is in `spikes/powersync/results/` at commit 015ee7b.

- **Control:** the same script with `InMemoryVFS` in Chromium must fail cases 3, 4 and 6, and does.
- **WebKit reloads:** 100 offline reloads passed with both `auto` and `OPFSCoopSyncVFS`. This targets a [known Safari bug](https://bugs.webkit.org/show_bug.cgi?id=316904) in which the database can fail to open after a reload.

### As an installed web app

| Browser | Result |
|---|---|
| Google Chrome | **Pass.** Installed, then opened in its own window with the backend and web server stopped. Rows written before and after opening survived 10 reloads and a second restart, then synced both ways |
| Safari (Dock app) | **Open.** Playwright cannot drive Safari or its Dock apps, so this needs the hand check below, with the real client |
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
- use HTTPS (or `localhost`);
- send a Content-Security-Policy, see below.

**Content-Security-Policy:** the web app keeps the session tokens in `localStorage`, where any script that runs on the page can read them. So only the app's own scripts may run, and the page may only talk to our servers. Send this header, in one line, with every file, also with `/sw.js` and the workers under `/assets/`:

```text
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; manifest-src 'self'; connect-src 'self' https://<supabase> https://<api> https://<powersync> wss://<powersync>; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

- The three servers are those of `VITE_SUPABASE_URL`, `VITE_API_URL` and `VITE_POWERSYNC_URL`. PowerSync needs `wss://` as well, because WebKit and Firefox sync over a WebSocket.
- `'wasm-unsafe-eval'` is for SQLite. Never add `'unsafe-inline'` or `'unsafe-eval'` to `script-src`: that would undo the protection. A host that adds scripts of its own, such as analytics, must not.
- It has to be a header: `frame-ancestors` does not work in a `<meta>` tag.
- The service worker stores the page with its headers. Browsers that have the app get a changed policy only with the next version, not when the header alone changes.
- It limits what a script from elsewhere can do. It does not protect against a harmful dependency that is built into the app.

`offline.spec.ts` runs the built app with this policy (and `http:` and `ws:` addresses) in Chromium, WebKit and Firefox. The e2e server (`e2e/site.ts`) serves the policy, so the browser tests run under it, and `policy.spec.ts` checks that the editor asks it for nothing it does not allow. The description editor is written against the policy. Pasted HTML is rebuilt from an allow-list in the parser's own document (`src/editor/paste.ts`), and the policy is the second layer: `script-src` without `'unsafe-inline'` stops handler attributes such as `onerror` on anything that gets through the allow-list, and `style-src 'self'` stops inline styles — a host must not add `'unsafe-inline'` to `style-src` either. The parser reads the raw `style` attribute for bold and italic, because the policy empties `el.style`. The Mac app has its own, in `apps/desktop/src/protocol.ts`.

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

**Open: nobody has done this yet.** It takes about 15 minutes on a Mac with macOS 14 or later. It uses the real client and only the test stack, so no real data is involved.

**Set up**

1. Start Docker Desktop. In Terminal, go to the folder of this repository and run:

   ```sh
   npm install
   npm run stack:start -w @graphbrain/server
   cp -n apps/server/.env.example apps/server/.env
   cp -n apps/client/.env.example apps/client/.env
   npm run build -w @graphbrain/client
   ```

   `cp -n` keeps a file that is already there. If you had one, check that its addresses are the test stack's (ports 553xx) before the build.
2. In the same folder, run each of these in a Terminal window of its own and leave both open:

   ```sh
   npm run dev -w @graphbrain/server
   npm run preview -w @graphbrain/client
   ```

3. In Safari, open `http://localhost:5173`. Choose **Create an account**, with any name, an address such as `hand-check@example.com` and a password that you can type again. Create a company with any name. **Pass:** the badge at the bottom left says "Synced".
4. Choose File > Add to Dock, then Add. Close the Safari window and open the new app from the Dock. Sign in there: it does not share storage with Safari. Wait for "Synced".

**Go offline**

5. Press Control-C in both windows from step 2. Then run:
   `docker stop graphbrain-test-powersync-powersync-1 supabase_kong_graphbrain-test`
6. **Pass:** within a minute the badge says "Offline". Open Departments, press **New department**, call it `Made offline` and create it. The badge should say "Offline, 1 to upload".
7. Quit the app with Command-Q and open it again from the Dock. **Pass:** it opens, and Departments shows `Made offline`. The badge says "Offline, 1 to upload" again.
8. Stay on Departments and reload with Command-R 20 times. **Pass:** `Made offline` is there every time. **Fail:** a message that data did not open, a sign-in page, or a missing row. Write down the message.

**Go back online**

9. Run `docker start graphbrain-test-powersync-powersync-1 supabase_kong_graphbrain-test`, and then the two commands of step 2 again. **Pass:** within a minute the badge says "Synced".
10. In Chrome, open `http://localhost:5173` and sign in with the same address and password. **Pass:** Departments shows `Made offline`. Rename it there. **Pass:** the Dock app shows the new name without a reload.

**Also worth a pass**

- Steps 3 and 5 to 10 in a normal Firefox release, in a tab. Quit and open Firefox in step 7.
- An invitation: invite `second@example.com` in the Dock app, read the email at `http://127.0.0.1:55324` and open its link in Chrome after signing out there.

Press Control-C in both windows when you are done, and remove the app from the Dock. `npm run stack:stop -w @graphbrain/server` stops the test stack and deletes its data.

Everything but Safari itself, the Dock and the Firefox part was rehearsed on 2026-12-26 with these commands: steps 3 and 5 to 10 in Playwright's WebKit, in a tab, with 20 reloads.

### Not covered

- iPhone and iPad, where web apps are installed from the Share menu.
- A signed Electron build, Windows or Linux. A packaged, unsigned one (`asar`) is now tested in `apps/desktop/e2e`.
- Several windows or tabs writing at once, and starting offline after the sign-in token has expired. Both are now tested in `apps/client/e2e` (Playwright's Chromium and WebKit).
- Browsers clearing stored data, large databases, and conflicting edits.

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

## Acceptance of stage 1 (2026-12-26)

**Result: everything that can be tested automatically passes. Safari itself is open, see "To check by hand: Safari", and so is a normal Firefox release.** All of it ran against the test stack.

| Suite | Passed |
|---|---|
| Old app: `npm test`, `npm run build` | 653, and it builds |
| `packages/domain`, `packages/ui`, `apps/client`, `apps/desktop`, unit | 102, 206, 335, 77 |
| `apps/server`, with the database and sync | 493 |
| `packages/ui` in browsers | 32 |
| `apps/client` in browsers | 99 |
| `apps/desktop`, the packaged Mac app | 9 |

`npm run lint:workspaces` and the type checks of all workspaces are clean. The old app has 45 lint problems and 2 type errors, as before stage 1.

### What is tested where

| Subject | Tests |
|---|---|
| Sign up, create a company, invite, join, work offline, reconnect, agree | `journey.spec.ts` in `apps/client/e2e` (Chromium, WebKit, Firefox) and in `apps/desktop/e2e` (two Macs) |
| Every cell of the permission table | `apps/server/test/matrix.test.ts` through the write API or route and two devices; `rls.test.ts` for the database |
| Other companies, table by table | `streams.test.ts` for reading, `sync.test.ts`, `people.test.ts` and `invitations.test.ts` for changing |
| Two admins who make each other their manager offline | `apps/client/e2e/journey.spec.ts`; at the same moment in `sync.test.ts` |
| 300 people | `perf.spec.ts` in `apps/client/e2e`, `journey.spec.ts` in `apps/desktop/e2e`; buckets and first sync in `scale.test.ts` |
| Starting offline, updates, many tabs, expired tokens | `offline.spec.ts` and `data.spec.ts` in `apps/client/e2e` |

The specs of journey, speed and offline start (18 tests) also passed once in the installed Google Chrome 159.0.8154.113, headless.

### Speed with 300 people

50 departments and over 2,000 audit events. Milliseconds from the click until the screen is painted: the median of 5, and the slowest in brackets. The limit is 200. First sync is from "Sign in" until all 300 people are listed; its limit is 30 seconds.

| Screen | Chromium | WebKit | Firefox | Mac app |
|---|---|---|---|---|
| Home | 13 (14) | 29 (29) | 29 (31) | 29 (29) |
| People | 31 (33) | 62 (76) | 56 (69) | 33 (36) |
| Person | 18 (23) | 42 (47) | 25 (33) | 33 (34) |
| Departments | 27 (31) | 48 (59) | 51 (54) | 30 (45) |
| Department | 16 (18) | 33 (33) | 32 (36) | 33 (34) |
| Company settings | 15 (16) | 31 (32) | 33 (38) | 32 (34) |
| Audit log | 23 (24) | 34 (40) | 46 (48) | 32 (33) |
| Unsynced changes | 16 (16) | 30 (34) | 32 (35) | 32 (33) |
| Search | 16 (16) | 32 (33) | 30 (36) | 32 (33) |
| First sync | 1.0 s | 1.2 s | 1.3 s | 0.9 s |

This is a fast Mac with the servers on the same machine. A slow computer or network was not tested.

### Parts of the spec that are not met, or not proven

- **Safari** (sections 3 and 12): never tested, nor its Dock app. WebKit passes, which is a good sign and no proof. A normal Firefox release is not tested either.
- **`graphbrain://` for invitations** (section 9): the Mac app opens such links, but nothing makes them. The email leads to the web app, and the page there does not offer to open the Mac app. That macOS hands a link to the app is not tested, only what the app does with it.
- **Keychain** (section 9): all tests use Chromium's mock. The real one is not tested.
- **Accessibility** (section 8): the contrast of the design colours, keyboard use and focus are tested. No screen reader and no automated audit of whole pages was used.
- **A local database with an older schema** (section 10): there has been only one schema, so this is not tested. A damaged database and a client that is too old are.
