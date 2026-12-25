import { Button, Dialog } from '@graphbrain/ui'
import { Fragment } from 'react'
import { useSingleKeys } from '../lib/settings'

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform)

/** Add a row here for every new shortcut. */
const shortcuts = (): [string, string[]][] => [
  ['Search and commands', isMac() ? ['⌘', 'K'] : ['Ctrl', 'K']],
  ['Move through a list', ['↑', '↓']],
  ['Open what is chosen', ['↩']],
  ['Close or cancel', ['esc']],
  ['Show this list', ['?']],
]

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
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
        {shortcuts().map(([label, keys]) => (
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
          <span className="ui-help">Turn this off if ? opens this by accident.</span>
        </span>
      </label>
    </Dialog>
  )
}
