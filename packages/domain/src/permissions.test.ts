import { describe, expect, it } from 'vitest'
import { can, type Action, type Role } from './index'

const roles: Role[] = ['admin', 'hr', 'finance', 'member', 'guest']

// Spec section 5, one row per action, columns in `roles` order.
const table: Record<Action, [boolean, boolean, boolean, boolean, boolean]> = {
  'directory.viewAll': [true, true, true, true, false],
  'profile.editOwn': [true, true, true, true, true],
  'people.invite': [true, true, false, false, false],
  'people.changeRole': [true, false, false, false, false],
  'people.deactivate': [true, true, false, false, false],
  'org.editStructure': [true, true, false, false, false],
  'org.editSettings': [true, false, false, false, false],
  'audit.read': [true, false, false, false, false],
}

const cells = (Object.keys(table) as Action[]).flatMap((action) =>
  roles.map((role, i) => ({ role, action, allowed: table[action][i]! })),
)

describe('can', () => {
  it.each(cells)('$role $action -> $allowed', ({ role, action, allowed }) => {
    expect(can(role, action)).toBe(allowed)
  })

  it.each(cells.filter((c) => !c.allowed))(
    '$role $action stays false whatever the target',
    ({ role, action }) => {
      for (const target of roles) {
        expect(can(role, action, { role: target })).toBe(false)
      }
    },
  )

  it.each(['people.invite', 'people.deactivate'] as const)(
    'hr %s is limited to non-admin targets',
    (action) => {
      expect(can('hr', action, { role: 'admin' })).toBe(false)
      for (const target of ['hr', 'finance', 'member', 'guest'] as const) {
        expect(can('hr', action, { role: target })).toBe(true)
      }
    },
  )

  it.each(['people.invite', 'people.changeRole', 'people.deactivate'] as const)(
    'admin %s applies to every target role',
    (action) => {
      for (const target of roles) {
        expect(can('admin', action, { role: target })).toBe(true)
      }
    },
  )
})
