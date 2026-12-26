import { execFileSync } from 'node:child_process'
import { STACK } from '../../client/e2e/stack'
import { ADDRESSES, FOLDER, RELEASE } from './mac'

/**
 * Packages the app as `npm run dist` does, but for the test stack, and with the one fuse and
 * the debugging port that Playwright needs to control the main process.
 */
export default function build() {
  const run = (...args: string[]) =>
    execFileSync('npx', args, {
      cwd: FOLDER,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {
        ...process.env,
        GRAPHBRAIN_TEST_BUILD: 'yes',
        VITE_SUPABASE_URL: ADDRESSES.auth,
        VITE_SUPABASE_PUBLISHABLE_KEY: STACK.publishableKey,
        VITE_API_URL: ADDRESSES.api,
        VITE_POWERSYNC_URL: ADDRESSES.sync,
      },
    })
  run('npm', 'run', 'build')
  run(
    'electron-builder',
    '--mac',
    '--publish',
    'never',
    `-c.directories.output=${RELEASE}`,
    '-c.electronFuses.enableNodeCliInspectArguments=true',
  )
}
