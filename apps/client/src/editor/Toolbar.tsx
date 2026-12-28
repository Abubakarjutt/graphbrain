import type { LineKind } from '@graphbrain/description'
import { Button, IconButton, Input, Popover, type IconName } from '@graphbrain/ui'
import type { Editor } from '@tiptap/core'
import { Fragment, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react'
import { linkTarget, openLink } from './links'
import { selectedLines } from './line'
import { startMention } from './mentions'

type Action = {
  id: string
  icon: IconName
  label: string
  keys?: string
  run: (editor: Editor) => void
  /** For what can be on or off. */
  isOn?: (editor: Editor) => boolean
  /** Why it cannot be used now. */
  unavailable?: (editor: Editor) => string | undefined
}

const isMac = /Mac|iP(hone|ad)/.test(navigator.platform)
const mod = (key: string) => (isMac ? `⌘${key}` : `Ctrl+${key}`)
const shiftMod = (key: string) => (isMac ? `⇧⌘${key}` : `Ctrl+Shift+${key}`)

const linesOf = (editor: Editor) => selectedLines(editor.state).map(([line]) => line)
const allAre = (kind: LineKind) => (editor: Editor) => linesOf(editor).every((line) => line.attrs.kind === kind)
const inCode = (editor: Editor) => (allAre('code')(editor) ? 'Code has no formatting' : undefined)

const mark = (name: 'bold' | 'italic' | 'code', label: string, keys: string): Action => ({
  id: name,
  icon: name,
  label,
  keys,
  run: (editor) => editor.commands.toggleMark(name),
  isOn: (editor) => editor.isActive(name),
  unavailable: inCode,
})
const kind = (of: LineKind, icon: IconName, label: string): Action => ({
  id: of,
  icon,
  label,
  run: (editor) => editor.commands.toggleKind(of),
  isOn: allAre(of),
})
const link: Action = {
  id: 'link',
  icon: 'link',
  label: 'Link',
  run: () => {}, // opens the form
  isOn: (editor) => editor.isActive('link'),
  unavailable: inCode,
}
const mention: Action = {
  id: 'mention',
  icon: 'at',
  label: 'Mention somebody',
  keys: '@',
  run: startMention,
  unavailable: (editor) => (allAre('code')(editor) ? 'Code has no mentions' : undefined),
}
const GROUPS: Action[][] = [
  [mark('bold', 'Bold', mod('B')), mark('italic', 'Italic', mod('I')), mark('code', 'Code', mod('E')), link, mention],
  [
    kind('heading', 'heading', 'Heading'),
    kind('bullet', 'bullets', 'Bulleted list'),
    kind('number', 'numbers', 'Numbered list'),
    kind('check', 'checks', 'Checklist'),
    kind('code', 'codeblock', 'Code block'),
  ],
  [
    {
      id: 'outdent',
      icon: 'outdent',
      label: 'Indent less',
      keys: isMac ? '⇧Tab' : 'Shift+Tab',
      run: (editor) => editor.commands.indentLines(-1),
    },
    {
      id: 'indent',
      icon: 'indent',
      label: 'Indent more',
      keys: 'Tab',
      run: (editor) => editor.commands.indentLines(1),
    },
  ],
  [
    {
      id: 'undo',
      icon: 'undo',
      label: 'Undo',
      keys: mod('Z'),
      run: (editor) => editor.commands.undo(),
      unavailable: (editor) => (editor.can().undo() ? undefined : 'Nothing of yours to undo'),
    },
    {
      id: 'redo',
      icon: 'redo',
      label: 'Redo',
      keys: shiftMod('Z'),
      run: (editor) => editor.commands.redo(),
      unavailable: (editor) => (editor.can().redo() ? undefined : 'Nothing to redo'),
    },
  ],
]
const ACTIONS = GROUPS.flat()

/** Which actions are on and which cannot be used, as text, so that React sees when that changes. */
const stateOf = (editor: Editor) =>
  JSON.stringify(ACTIONS.map((action) => [action.isOn?.(editor), action.unavailable?.(editor)]))

/** Formatting for what is selected in the editor. One Tab stop; the arrow keys go along the buttons. */
export function Toolbar({ editor }: { editor: Editor }) {
  const state = useSyncExternalStore(
    (changed) => {
      editor.on('transaction', changed)
      return () => editor.off('transaction', changed)
    },
    () => stateOf(editor),
  )
  const now = JSON.parse(state) as [isOn?: boolean, unavailable?: string][]
  const [stop, setStop] = useState(ACTIONS[0]!.id)
  const [linking, setLinking] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  const linkButton = useRef<HTMLSpanElement>(null)

  function onKeyDown(e: KeyboardEvent) {
    const buttons = [...bar.current!.querySelectorAll('button')]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[e.key]
    if (at < 0 || to === undefined) return
    e.preventDefault()
    buttons.at(to % buttons.length)!.focus()
  }
  return (
    <>
      <div ref={bar} role="toolbar" aria-label="Formatting" className="editor-bar" onKeyDown={onKeyDown}>
        {GROUPS.map((group, g) => (
          <Fragment key={g}>
            {g > 0 && <span className="editor-bar-gap" />}
            {group.map((action) => {
              const [isOn, unavailable] = now[ACTIONS.indexOf(action)]!
              const { id, icon, label, keys } = action
              return (
                <span key={id} ref={action === link ? linkButton : undefined} onFocus={() => setStop(id)}>
                  <IconButton
                    icon={icon}
                    label={label}
                    tip={keys ? `${label} (${keys})` : label}
                    aria-pressed={action.isOn ? Boolean(isOn) : undefined}
                    aria-haspopup={action === link ? 'dialog' : undefined}
                    aria-expanded={action === link ? linking : undefined}
                    unavailable={unavailable ?? undefined}
                    tabIndex={stop === id ? 0 : -1}
                    onMouseDown={(e) => e.preventDefault()} // the cursor stays in the text
                    onClick={() => (action === link ? setLinking(!linking) : action.run(editor))}
                  />
                </span>
              )
            })}
          </Fragment>
        ))}
      </div>
      <LinkForm editor={editor} open={linking} anchor={linkButton} onClose={() => setLinking(false)} />
    </>
  )
}

type LinkFormProps = {
  editor: Editor
  open: boolean
  anchor: React.RefObject<HTMLSpanElement | null>
  onClose: () => void
}
function LinkForm({ editor, open, anchor, onClose }: LinkFormProps) {
  const [error, setError] = useState<string>()
  // Focus goes back to a button, not to what is around it.
  const button = {
    get current() {
      return anchor.current?.querySelector('button') ?? null
    },
  }
  const isLink = editor.isActive('link')
  const close = () => {
    setError(undefined)
    onClose()
  }
  const back = () => {
    close()
    editor.view.focus()
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    e.stopPropagation() // it can be inside another form
    const href = linkTarget(String(new FormData(e.currentTarget).get('address')))
    if (!href) return setError('Enter a web or e-mail address, such as example.com')
    const { empty } = editor.state.selection
    if (isLink || !empty) editor.chain().extendMarkRange('link').setLink({ href }).run()
    else editor.commands.insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] })
    back()
  }
  return (
    <Popover open={open} anchor={button} label="Link" onClose={close} className="editor-link">
      <form noValidate onSubmit={save}>
        <Input
          label="Address"
          name="address"
          type="url"
          autoComplete="off"
          defaultValue={(editor.getAttributes('link').href as string | undefined) ?? ''}
          error={error}
        />
        <div className="editor-link-foot">
          {isLink && (
            <Button variant="quiet" onClick={() => openLink(String(editor.getAttributes('link').href))}>
              Open link
            </Button>
          )}
          {isLink && (
            <Button
              variant="quiet"
              onClick={() => {
                editor.chain().extendMarkRange('link').unsetLink().run()
                back()
              }}
            >
              Remove link
            </Button>
          )}
          <Button variant="primary" type="submit">
            {isLink ? 'Change link' : 'Add link'}
          </Button>
        </div>
      </form>
    </Popover>
  )
}
