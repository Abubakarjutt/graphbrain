import { Icon, type IconName } from '@graphbrain/ui'
import type { ReactNode } from 'react'

export function Notice({ icon, action, children }: { icon: IconName; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="note">
      <Icon name={icon} />
      <span>{children}</span>
      {action}
    </div>
  )
}
