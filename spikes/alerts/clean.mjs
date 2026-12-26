// Takes the test build out of macOS's list of apps, and deletes it.
import { execFileSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('stage/release/mac-arm64/GraphbrainAlertsProof.app', import.meta.url))
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
if (existsSync(app)) execFileSync(LSREGISTER, ['-u', app])
rmSync(fileURLToPath(new URL('stage', import.meta.url)), { recursive: true, force: true })
