import type { ButtonProps, IconButtonProps } from '@graphbrain/ui'
import { cloneElement, type ReactElement } from 'react'
import { useOffline } from '../lib/online'

/**
 * Around a Button or IconButton that needs a connection. Offline it keeps its place and
 * can still be reached, but does nothing except give the reason.
 */
export function OnlineOnly({
  reason,
  children,
}: {
  reason: string
  children: ReactElement<ButtonProps | IconButtonProps>
}) {
  if (!useOffline()) return children
  return cloneElement(children, { unavailable: reason, icon: 'offline' })
}
