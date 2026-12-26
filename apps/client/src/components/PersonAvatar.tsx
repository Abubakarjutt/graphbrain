import { Avatar } from '@graphbrain/ui'
import { useEffect, useSyncExternalStore } from 'react'
import { useDataClient } from '../data/client'
import { useOffline } from '../lib/online'

/** The photo when it is here, and initials until then or without one. */
export function PersonAvatar({ name, path, large }: { name: string; path: string | null; large?: boolean }) {
  const { photos } = useDataClient()
  const offline = useOffline()
  const photo = useSyncExternalStore(photos.subscribe, () => (path ? photos.url(path) : undefined))
  useEffect(() => {
    if (path && !offline) photos.want(path)
  }, [photos, path, offline])
  return <Avatar name={name} photo={photo} large={large} />
}
