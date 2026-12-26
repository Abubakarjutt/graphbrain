import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import { readConfig } from '../client/src/data/config'

const client = fileURLToPath(new URL('../client', import.meta.url))

/** The main process and the preload. `npm run build` puts the client build next to them. */
export default defineConfig(({ mode }) => {
  // The same settings as the client's. Fails when one is missing.
  const { supabaseUrl, apiUrl, powerSyncUrl } = readConfig(loadEnv(mode, client, 'VITE_'))
  return {
    define: {
      SERVERS: JSON.stringify([supabaseUrl, apiUrl, powerSyncUrl]),
      TEST_BUILD: JSON.stringify(process.env.GRAPHBRAIN_TEST_BUILD === 'yes'),
    },
    build: {
      ssr: true,
      target: 'node24',
      emptyOutDir: false,
      rolldownOptions: {
        input: { main: 'src/main.ts', preload: 'src/preload.ts' },
        external: ['electron'],
        // CommonJS, because a sandboxed preload can be nothing else.
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  }
})
