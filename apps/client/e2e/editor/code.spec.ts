import { inRoom, is, type, L, PLAIN } from './room'

const CODE = [...L('text', 'before'), ...L('code', 'function a() {', '  return 1', '}'), ...L('text', 'after')]
inRoom('typing, Enter keeps the indent, Tab, and nothing becomes bold or a link', CODE, async (room) => {
  const { a } = room
  await a.call('caret', 'return 1')
  await a.key('Enter')
  await a.type('**x** `y` https://example.com ')
  await room.fromB(...type('before', ' zulu'))
  await a.key('Enter')
  await a.key('Tab')
  await a.type('z')
  await a.key('Shift+Tab')
  is('lines', await a.shape(), [
    'text|before zulu',
    'code|function a() {',
    'code|  return 1',
    'code|  **x** `y` https://example.com ',
    'code|  z',
    'code|}',
    'text|after',
  ])
})
inRoom('Enter in an empty code line leaves the code', L('code', 'x'), async ({ a }) => {
  await a.call('caret', 'x')
  await a.key('Enter')
  await a.key('Enter')
  await a.type('text')
  is('lines', await a.shape(), ['code|x', 'text|text'])
})
inRoom('bold does nothing in code; making a line code takes its bold away', PLAIN, async ({ a }) => {
  await a.call('select', 'bravo')
  await a.key('ControlOrMeta+b')
  await a.do(() => ed.editor.commands.toggleKind('code'))
  is('made code', (await a.shape())[0], 'code|alpha bravo charlie delta')
  await a.key('ControlOrMeta+b')
  is('bold', (await a.shape())[0], 'code|alpha bravo charlie delta')
})
inRoom('paste of formatted text into code comes as plain lines, spaces kept', CODE, async (room) => {
  const { a } = room
  await a.call('caret', 'return 1')
  await room.b.do(...type('return', ' zulu'))
  await a.call('paste', { 'text/plain': ' +\n    2\n\n\t<b>3</b>', 'text/html': '<b>no</b>' })
  await room.settle()
  is('lines', await a.shape(), [
    'text|before',
    'code|function a() {',
    'code|  return zulu 1 +',
    'code|    2',
    'code|',
    'code|\t<b>3</b>',
    'code|}',
    'text|after',
  ])
})
inRoom('both write in one block, one presses Enter where the other types', CODE, async (room) => {
  const { a, b } = room
  await a.call('caret', 'return')
  await a.key('Enter')
  await a.type('A1')
  await b.call('caret', 'return 1')
  await b.type(' + 2')
  await b.key('Enter')
  await b.type('B1')
  await room.settle()
  is('lines', await a.shape(), [
    'text|before',
    'code|function a() {',
    'code|  return',
    'code|  A1 1 + 2',
    'code|  B1',
    'code|}',
    'text|after',
  ])
})
inRoom('one makes a line of the block text while the other types in it and below', CODE, async (room) => {
  const { a, b } = room
  await a.call('caret', 'return')
  await a.do(() => ed.editor.commands.toggleKind('code'))
  await b.call('caret', 'return 1')
  await b.type(' + 2')
  await b.call('caret', '}')
  await b.type(';')
  await room.settle()
  is('lines', await a.shape(), ['text|before', 'code|function a() {', 'text|  return 1 + 2', 'code|};', 'text|after'])
})
inRoom('one makes a line code while the other makes a word in it bold', PLAIN, async (room) => {
  const { a, b } = room
  await a.call('caret', 'alpha')
  await a.do(() => ed.editor.commands.toggleKind('code'))
  await b.call('select', 'bravo')
  await b.key('ControlOrMeta+b')
  await room.settle()
  const merged = (await a.shape())[0]
  await a.call('caret', 'delta')
  await a.type('!')
  await room.settle()
  is('after the next letter', (await b.call('shape'))[0], 'code|alpha bravo charlie delta!')
  return { merged }
})
