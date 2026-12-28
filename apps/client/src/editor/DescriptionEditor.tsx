import { textOf } from '@graphbrain/description'
import { Editor } from '@tiptap/core'
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import type * as Y from 'yjs'
import { LineBinding } from './binding'
import './editor.css'
import { editorExtensions } from './extensions'
import { startMention, type Person } from './mentions'
import { Toolbar } from './Toolbar'

export type EditorHandle = {
  focus: () => void
  /** Types the "@" that opens the list of people. */
  mention: () => void
}

export type DescriptionEditorProps = {
  ref?: Ref<EditorHandle>
  /** Loaded with `keepFormatting`. What arrives later goes through the binding. */
  doc: Y.Doc
  /**
   * Called with a new binding for each `doc`. While `binding.waiting`, send no rows. What it returns is called
   * after the editor has closed: by then nothing waits, and everything still unsent must be sent or kept.
   */
  onBinding: (binding: LineBinding) => void | (() => void)
  /** What it is, for screen readers. */
  label: string
  /** Who may be mentioned. */
  people: Person[]
  /** False for a person who may only read. */
  editable: boolean
  /** Shown while there is no text. */
  placeholder?: string
  /** False for a short text, such as a comment. Its shortcuts work all the same. */
  toolbar?: boolean
}

const noText = ({ state: { doc } }: Editor) =>
  doc.childCount === 1 && doc.firstChild!.attrs.kind === 'text' && doc.firstChild!.content.size === 0
const never = () => () => {}

/** A task's description, edited together with others. */
export function DescriptionEditor(props: DescriptionEditorProps) {
  const { ref, doc, onBinding, label, people, editable, placeholder, toolbar = true } = props
  const place = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const hintId = useId()
  const latest = useRef({ onBinding, people, editable })
  useLayoutEffect(() => {
    latest.current = { onBinding, people, editable }
  })

  useEffect(() => {
    const binding = new LineBinding(textOf(doc))
    const created = new Editor({
      element: place.current,
      injectCSS: false, // it is in editor.css
      editable: latest.current.editable,
      extensions: editorExtensions({ binding, people: () => latest.current.people }),
    })
    const close = latest.current.onBinding(binding)
    setEditor(created)
    return () => {
      setEditor(null)
      created.destroy()
      close?.()
    }
  }, [doc])
  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable, false)
  }, [editor, editable])
  useEffect(() => {
    if (!editor) return
    editor.setOptions({
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': label,
          'aria-readonly': String(!editable),
          ...(placeholder ? { 'aria-placeholder': placeholder } : {}),
          ...(editable ? { 'aria-describedby': hintId } : { tabindex: '0' }),
        },
      },
    })
  }, [editor, label, editable, hintId, placeholder])

  useImperativeHandle(
    ref,
    () => ({ focus: () => editor?.commands.focus('end'), mention: () => editor && startMention(editor) }),
    [editor],
  )
  const isEmpty = useSyncExternalStore(
    editor
      ? (changed) => {
          editor.on('transaction', changed)
          return () => editor.off('transaction', changed)
        }
      : never,
    () => editor !== null && noText(editor),
  )

  return (
    <div className="editor">
      {editor && editable && toolbar && <Toolbar editor={editor} />}
      <div className="editor-page">
        <div ref={place} className="editor-text" />
        {placeholder && isEmpty && (
          <p className="editor-empty" aria-hidden="true">
            {placeholder}
          </p>
        )}
      </div>
      <p id={hintId} hidden>
        Tab indents. Press Escape and then Tab to leave the text.
      </p>
    </div>
  )
}
