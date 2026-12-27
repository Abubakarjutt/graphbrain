import { textOf } from '@graphbrain/description'
import { Editor } from '@tiptap/core'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { LineBinding } from './binding'
import './editor.css'
import { editorExtensions } from './extensions'
import type { Person } from './mentions'
import { Toolbar } from './Toolbar'

export type DescriptionEditorProps = {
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
}

/** A task's description, edited together with others. */
export function DescriptionEditor({ doc, onBinding, label, people, editable }: DescriptionEditorProps) {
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
          ...(editable ? { 'aria-describedby': hintId } : { tabindex: '0' }),
        },
      },
    })
  }, [editor, label, editable, hintId])

  return (
    <div className="editor">
      {editor && editable && <Toolbar editor={editor} />}
      <div ref={place} className="editor-text" />
      <p id={hintId} hidden>
        Tab indents. Press Escape and then Tab to leave the text.
      </p>
    </div>
  )
}
