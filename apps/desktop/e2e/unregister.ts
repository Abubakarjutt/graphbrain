import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { APP, FOLDER, RELEASE } from './mac'

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

/** macOS notes every app that ran as one for `graphbrain://`. The one for tests must not get links. */
export default function unregister() {
  execFileSync(LSREGISTER, ['-u', APP])
  rmSync(join(FOLDER, RELEASE), { recursive: true, force: true })
}
