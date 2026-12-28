import type { MenuKind } from './TaskMenu'

/** The link of the task that something is part of, and so its id. */
export function taskAround(target: EventTarget | Element | null): { id: string; link: HTMLElement } | null {
  const link = (target as Element | null)?.closest?.('.card, .row')?.querySelector<HTMLElement>('[data-id]')
  return link ? { id: link.dataset.id!, link } : null
}

/** Where a menu for this task opens: at its button for that, or at the task when it has none. */
export function menuPlace(container: Element | null, id: string, kind: MenuKind): HTMLElement | null {
  const link = [...(container?.querySelectorAll<HTMLElement>('[data-id]') ?? [])].find((one) => one.dataset.id === id)
  const item = link?.closest<HTMLElement>('.card, .row')
  return item?.querySelector<HTMLElement>(`[data-menu=${kind}]`) ?? item ?? null
}

/** One click handler for a whole list, so that hundreds of tasks need none of their own. */
export function onPress(
  e: React.MouseEvent,
  { onOpen, onMenu, onFold }: { onOpen: (id: string) => void; onMenu: (kind: MenuKind, id: string, at: HTMLElement) => void; onFold?: (id: string) => void },
) {
  const target = e.target as Element
  const task = taskAround(target)
  if (!task) return
  const menu = target.closest<HTMLElement>('[data-menu]')
  if (menu) return onMenu(menu.dataset.menu as MenuKind, task.id, menu)
  if (target.closest('[data-fold]')) return onFold?.(task.id)
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return // a new tab or window
  e.preventDefault()
  task.link.focus({ preventScroll: true })
  onOpen(task.id)
}
