import { useEffect, useSyncExternalStore } from 'react'
import type { OpenDescription } from '../../src'
import { createStore } from '../../src/data/browser'
import { DescriptionEditor } from '../../src/editor/DescriptionEditor'

/** What the task panel will do with a description. */
export const shownDescription = createStore<{ description: OpenDescription; canEdit: boolean } | null>(null)

export function Description() {
  const shown = useSyncExternalStore(shownDescription.subscribe, shownDescription.get)
  return shown && <Open {...shown} />
}

function Open({ description, canEdit }: { description: OpenDescription; canEdit: boolean }) {
  const { doc, problem } = useSyncExternalStore(description.state.subscribe, description.state.get)
  useEffect(() => () => void description.close(), [description])
  return (
    <>
      <p data-testid="problem">{problem}</p>
      {doc && (
        <DescriptionEditor doc={doc} onBinding={description.bind} label="Description" people={[]} editable={canEdit} />
      )}
    </>
  )
}
