import { can, type Role } from '@graphbrain/domain'
import { Button, Dialog } from '@graphbrain/ui'
import { Fragment } from 'react'
import { useCompany } from '../lib/company'
import { useSingleKeys } from '../lib/settings'

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform)

/** Add a row here for every new shortcut. */
const shortcuts = (role: Role): [string, string[]][] => [
  ['Search and commands', isMac() ? ['⌘', 'K'] : ['Ctrl', 'K']],
  ['Move through a list', ['↑', '↓']],
  ['Open what is chosen', ['↩']],
  ['Close or cancel', ['esc']],
  ['Filter people or tasks', ['F']],
  ['New task', ['C']],
  ['Status, priority or assignee of a task', ['S', 'P', 'A']],
  ['Move a card on the board', isMac() ? ['⌥', '←', '→', '↑', '↓'] : ['Alt', '←', '→', '↑', '↓']],
  ...(can(role, 'people.invite') ? [['Invite people', ['I']] as [string, string[]]] : []),
  ['Edit what is open', ['E']],
  ['Show this list', ['?']],
]

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { role } = useCompany()
  const [singleKeys, setSingleKeys] = useSingleKeys()
  return (
    <Dialog
      open={open}
      title="Keyboard shortcuts"
      onClose={onClose}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <p>Every shortcut also has a button on screen.</p>
      <dl className="shortcuts">
        {shortcuts(role).map(([label, keys]) => (
          <Fragment key={label}>
            <dt>{label}</dt>
            <dd>
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </dd>
          </Fragment>
        ))}
      </dl>
      <label className="check">
        <input type="checkbox" checked={singleKeys} onChange={(e) => setSingleKeys(e.target.checked)} />
        <span>
          Use single-key shortcuts
          <br />
          <span className="ui-help">Turn this off if a letter or ? trigger things by accident.</span>
        </span>
      </label>
    </Dialog>
  )
}
