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
- A packaged, signed Electron build (`asar`), Windows or Linux.
- Several windows or tabs writing at once.
- Starting offline after the sign-in token has expired (one hour by default). Every run finished within that hour. Test this before relying on multi-day offline use.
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
