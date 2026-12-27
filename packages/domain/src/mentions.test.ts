import { expect, it } from 'vitest'
import { newlyMentioned } from './mentions'

const people = ['ann', 'bob', 'cid']

it('gives each new person once, in the order of the text', () => {
  expect(newlyMentioned([], ['bob', 'ann', 'bob'], people)).toEqual(['bob', 'ann'])
})
it('leaves out who was told before', () => {
  expect(newlyMentioned(['ann'], ['ann', 'bob'], people)).toEqual(['bob'])
  expect(newlyMentioned(['ann', 'bob'], ['bob', 'ann'], people)).toEqual([])
})
it('leaves out who is not on the project, so that they are told if they join and are mentioned then', () => {
  expect(newlyMentioned([], ['eve', 'cid'], people)).toEqual(['cid'])
  expect(newlyMentioned(['cid'], ['eve'], [...people, 'eve'])).toEqual(['eve'])
})
