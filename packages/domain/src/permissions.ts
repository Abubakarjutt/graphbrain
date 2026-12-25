import type { Role } from './roles'

export type Action =
  | 'directory.viewAll'
  | 'profile.editOwn'
  | 'people.invite'
  | 'people.changeRole'
  | 'people.deactivate'
  | 'org.editStructure'
  | 'org.editSettings'
  | 'audit.read'

// Spec section 5. Guests see only people sharing a department, so they lack
// directory.viewAll. Finance matches member until stage 4.
const allowed: Record<Action, readonly Role[]> = {
  'directory.viewAll': ['admin', 'hr', 'finance', 'member'],
  'profile.editOwn': ['admin', 'hr', 'finance', 'member', 'guest'],
  'people.invite': ['admin', 'hr'],
  'people.changeRole': ['admin'],
  'people.deactivate': ['admin', 'hr'],
  'org.editStructure': ['admin', 'hr'],
  'org.editSettings': ['admin'],
  'audit.read': ['admin'],
}

/**
 * `target` matters only for people.invite (the role being invited),
 * people.changeRole and people.deactivate. Without it, the answer is whether
 * the actor may do the action at all, so pass it whenever a target is known.
 */
export function can(actor: Role, action: Action, target?: { role: Role }): boolean {
  if (!allowed[action].includes(actor)) return false
  // HR invites and deactivates non-admins only.
  if (actor === 'hr' && (action === 'people.invite' || action === 'people.deactivate')) {
    return target?.role !== 'admin'
  }
  return true
}
