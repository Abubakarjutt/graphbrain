import { Button, useToast } from '@graphbrain/ui'
import { useRef, useState } from 'react'
import { updateProfile } from '../data/actions'
import { useDataClient } from '../data/client'
import { useActor, type Person } from '../lib/directory'
import { squarePhoto } from '../lib/picture'
import { problemText } from '../lib/problem'
import { OnlineOnly } from './OnlineOnly'

/** Your own photo. It is saved when it is chosen, not with the rest of the form. */
export function PhotoField({ person }: { person: Person }) {
  const { photos } = useDataClient()
  const actor = useActor()
  const toast = useToast()
  const input = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function use(file: File) {
    setBusy(true)
    setProblem(null)
    try {
      const path = await photos.upload(await squarePhoto(file))
      const saved = await updateProfile(actor, { avatarPath: path })
      if (saved.ok) toast('Photo changed')
      else {
        setProblem(saved.message)
        await photos.remove(path)
      }
    } catch (error) {
      setProblem(problemText(error))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    const saved = await updateProfile(actor, { avatarPath: null })
    if (!saved.ok) return setProblem(saved.message)
    button.current?.focus()
    toast('Photo removed')
  }

  return (
    <div className="photo-field" role="group" aria-label="Photo">
      <input
        ref={input}
        type="file"
        hidden
        accept="image/jpeg,image/png,image/webp"
        aria-label="Photo file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = '' // so that the same file can be chosen again
          if (file) void use(file)
        }}
      />
      <OnlineOnly reason="You're offline. Uploading a photo needs a connection.">
        <Button ref={button} icon="upload" busy={busy} onClick={() => input.current?.click()}>
          {busy ? 'Uploading…' : person.photo ? 'Change photo' : 'Upload photo'}
        </Button>
      </OnlineOnly>
      {person.photo && !busy && (
        <Button variant="quiet" onClick={() => void remove()}>
          Remove photo
        </Button>
      )}
      <div role="alert">{problem && <p className="ui-error">{problem}</p>}</div>
    </div>
  )
}
