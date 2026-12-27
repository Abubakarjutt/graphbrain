import { createRoot } from 'react-dom/client'
import {
  signOut,
  startDataClient,
  useDataState,
  useSyncState,
  writeChanges,
  type Attachment,
  type DataState,
  type TaskOfFile,
} from '../../src'
import type { Config } from '../../src/data/config'

declare global {
  interface Window {
    /** Set by the test before the page loads. */
    testConfig: Config
    app: typeof app
  }
}

const client = startDataClient(window.testConfig)

function openDb() {
  const state = client.state.get()
  if (state.phase !== 'open') throw new Error(`The database is not open but ${state.phase}.`)
  return state.db
}

function files() {
  if (!client.files) throw new Error('Nobody is signed in.')
  return client.files
}

const app = {
  session: client.session,
  signIn: (email: string, password: string) => client.session.signIn(email, password),
  signOut,
  query: (sql: string) => openDb().getAll<Record<string, unknown>>(sql),
  addFile: (task: TaskOfFile, name: string, content: string) =>
    files().add(task, new File([content], name, { type: 'text/plain' })),
  /** Its content, or why not. */
  readFile: (file: Attachment) =>
    files().open(file).then(
      (blob) => blob.text(),
      (error: Error) => `(${error.message})`,
    ),
  fileState: (id: string) => files().state(id),
  /** One transaction. */
  async addDepartments(orgId: string, names: string[]) {
    await writeChanges(openDb(), async (tx) => {
      for (const name of names) {
        await tx.execute('insert into departments (id, org_id, name) values (?, ?, ?)', [
          crypto.randomUUID(),
          orgId,
          name,
        ])
      }
    })
  },
}
window.app = app

const details = (state: DataState) => {
  if (state.phase === 'failed') return String(state.error)
  if (state.phase !== 'open') return ''
  const { signInNeeded, storage, recovery } = state
  return JSON.stringify({ signInNeeded, storage, recovery })
}

function Page() {
  const state = useDataState()
  const sync = useSyncState()
  return (
    <>
      <p data-testid="phase">{state.phase}</p>
      <p data-testid="details">{details(state)}</p>
      <p data-testid="sync">{Object.values(sync).join(' ')}</p>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
