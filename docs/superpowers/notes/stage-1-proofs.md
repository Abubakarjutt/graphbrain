# Stage 1 proofs

## Proof 1 and 2: PowerSync in Electron and browsers (2026-12-25)

**Result: every automated case passed. Real Safari has not been tested, so the Safari part of the gate is still open.**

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
3. **Offline restart:** quit the whole app or browser, reopen, row still there and still queued for upload.
4. **Offline reload:** write again after an offline start, then reload 10 times.
5. **Crash (Electron only):** kill the process right after a write, reopen, row still there.
6. **Second offline restart.**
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

Browser rows cover every case except 5.

- **Control:** the same script with `InMemoryVFS` in Chromium failed cases 3, 4 and 6, as it should.
- **WebKit reloads:** 100 offline reloads passed with both `auto` and `OPFSCoopSyncVFS`. This targets a [known Safari bug](https://bugs.webkit.org/show_bug.cgi?id=316904) in which the database can fail to open after a reload.
- **Installed web app:** the table runs used browser tabs. Separately, the app was installed in real Chrome, Chrome was quit and the server killed, and the installed app opened in a standalone window with its database ready. Installation was not tested in Firefox or WebKit.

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

### To check by hand

In real Safari on macOS, and on iOS if it matters:

1. Open the app, sign in, then File > Add to Dock. Sign in again in the Dock app, as its storage may be separate.
2. Stop the backend and the web server (commands below), add a row, quit the Dock app, reopen it. The row should be there.
3. Reload at least 20 times while offline, watching for "failed" in the status line.
4. Start everything again. The row should reach Postgres, and a row inserted there should appear.

Do this with `?vfs=OPFSCoopSyncVFS` and `?vfs=auto`. The page has no form; use the Web Inspector console: `await spike.signIn(email, password)`, `await spike.add('text')`.

Also worth one pass in a normal Firefox release.

### Not covered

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
./scripts/all.sh                    # or: node scripts/prove.mjs electron auto
node scripts/install-chrome.mjs     # opens Chrome windows
```

For the hand checks, serve the build with `node scripts/serve.mjs` (http://localhost:4173). Go offline by stopping it and running `docker stop graphbrain-powersync-powersync-1 supabase_kong_graphbrain`.

`setup.sql` is applied directly to the local database and is not a migration. `supabase db reset` removes the table, so run it again afterwards.
