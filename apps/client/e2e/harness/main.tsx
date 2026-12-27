import { plainText } from '@graphbrain/description'
import { createRoot } from 'react-dom/client'
import * as data from '../../src'
import {
  openDescription,
  openProject,
  signOut,
  startDataClient,
  useDataState,
  useSyncState,
  writeChanges,
  type Attachment,
  type DataState,
  type OpenProject,
  type Outcome,
  type TaskOfFile,
} from '../../src'
import type { Config } from '../../src/data/config'
import { Description, shownDescription } from './Description'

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

let project: OpenProject | null = null

function actor(orgId: string) {
  const state = client.state.get()
  if (state.phase !== 'open') throw new Error(`The database is not open but ${state.phase}.`)
  return { db: state.db, userId: state.userId, orgId }
}

const app = {
  /** One of the changes that the screens can make, by its name. The id of what it is about. */
  async change(name: string, orgId: string, values: unknown) {
    const make = (data as unknown as Record<string, (who: unknown, what: unknown) => Promise<Outcome>>)[name]!
    const outcome = await make(actor(orgId), values)
    if (!outcome.ok) throw new Error(outcome.message)
    return outcome.id
  },
  /** Its versions as plain text, the newest first. */
  async history(orgId: string, taskId: string) {
    const { versions } = await data.loadHistory(client.api, { orgId, taskId })
    const open = versions.map(({ id }) => data.loadVersion(client.api, { orgId, taskId, versionId: id }))
    return (await Promise.all(open)).map(({ doc }) => plainText(doc))
  },
  purgeHistory: (orgId: string, taskId: string) => data.purgeHistory(client.api, { orgId, taskId }),
  openProject(orgId: string, id: string) {
    project = openProject(actor(orgId), id)
  },
  projectState: () => project?.state.get(),
  closeProject: () => project?.close(),
  /** Shows the editor. */
  showDescription(orgId: string, taskId: string, membershipId: string, canEdit = true) {
    const description = openDescription(actor(orgId), { taskId, membershipId, canEdit })
    shownDescription.set({ description, canEdit })
  },
  hideDescription: () => shownDescription.set(null),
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
      <Description />
    </>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)
