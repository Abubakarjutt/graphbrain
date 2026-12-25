import { IconButton } from '@graphbrain/ui'
import { useTheme } from '../lib/theme'

export function ThemeToggle() {
  const { other, toggle } = useTheme()
  return (
    <IconButton
      icon={other === 'dark' ? 'moon' : 'sun'}
      label={`Switch to ${other} theme`}
      tip={`Switch to ${other}`}
      onClick={toggle}
    />
  )
}
