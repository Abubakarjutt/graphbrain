import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { LineBinding } from './binding'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    coEditing: {
      undo: () => ReturnType
      redo: () => ReturnType
    }
  }
}

/** Connects the editor to a LineBinding, and undo and redo with it. */
export const CoEditing = Extension.create<{ binding: LineBinding }>({
  name: 'coEditing',
  priority: 1000,
  onCreate() {
    this.options.binding.attach(this.editor)
  },
  onDestroy() {
    this.options.binding.destroy()
  },
  onTransaction({ transaction, appendedTransactions = [] }) {
    this.options.binding.write([transaction, ...appendedTransactions])
  },

  addCommands() {
    const step =
      (what: 'undo' | 'redo') =>
      () =>
      ({ editor, dispatch }: { editor: { view: { composing: boolean } }; dispatch?: unknown }) => {
        const { undoer } = this.options.binding
        if (editor.view.composing || !(what === 'undo' ? undoer.canUndo() : undoer.canRedo())) return false
        // Outside the command's own transaction, which would be dispatched on a document that is gone.
        if (dispatch) queueMicrotask(() => this.options.binding.step(what))
        return true
      }
    return { undo: step('undo'), redo: step('redo') }
  },
  addKeyboardShortcuts() {
    const run = (what: 'undo' | 'redo') => () => {
      this.editor.commands[what]()
      return true
    }
    return { 'Mod-z': run('undo'), 'Shift-Mod-z': run('redo'), 'Mod-y': run('redo') }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        view: ({ editable }) => ({
          update: (view, before) => {
            this.options.binding.check(before.doc === view.state.doc)
            if (view.editable && !editable) this.options.binding.editableAgain()
            editable = view.editable
          },
        }),
        props: {
          handleDOMEvents: {
            compositionstart: () => {
              this.options.binding.composes()
              return false
            },
            input: (_, event) => {
              // A ticked checkbox sends one as well. It is not text.
              if (!(event instanceof InputEvent)) return false
              const { isComposing, inputType } = event
              if (isComposing) this.options.binding.composes()
              // WebKit reports the text a composition ends in right before its end, and not as composing.
              else if (!/Composition/.test(inputType)) this.options.binding.endUnreported()
              return false
            },
            keydown: (_, event) => {
              // 229 is a key that the input method has taken.
              if (!event.isComposing && event.keyCode !== 229) this.options.binding.endUnreported()
              return false
            },
            compositionend: () => {
              this.options.binding.composed()
              return false
            },
            // The undo of the menu bar.
            beforeinput: (_, event) => {
              const what =
                event.inputType === 'historyUndo' ? 'undo' : event.inputType === 'historyRedo' ? 'redo' : null
              if (!what) return false
              event.preventDefault()
              this.editor.commands[what]()
              return true
            },
          },
        },
      }),
    ]
  },
})
