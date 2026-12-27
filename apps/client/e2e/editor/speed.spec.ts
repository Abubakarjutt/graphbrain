import { expect, test } from '@playwright/test'
import { Room, type SeedLine } from './room'

// How long people wait. Run alone, by npm run test:editor-speed: other tests beside it make it slower.
test.skip(!process.env.EDITOR_SPEED, 'only by npm run test:editor-speed')

const PROSE = 'Offline editing has to survive a train tunnel and still merge cleanly afterwards.'
const KINDS = ['text', 'bullet', 'check', 'code'] as const
const p95 = (times: number[]) => times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)]!

for (const size of [10, 1000, 5000])
  test(`${size} lines`, async ({ browser }) => {
    test.setTimeout(180_000)
    const seed = Array.from({ length: size }, (_, i): SeedLine => ({
      kind: KINDS[i % 4],
      text: `${i} ${PROSE}${i % 10 ? '' : ' @Ann'}`,
    }))
    const room = await Room.open(browser, seed, { timed: true })
    const { a, b } = room
    await a.call('caret', `${size >> 1} Offline`)
    await b.call('caret', `${size >> 1} Offline editing`)
    await a.do(() => {
      ed.editor.commands.scrollIntoView()
      ed.spent.write.length = ed.spent.receive.length = 0
      const keys: number[] = []
      addEventListener(
        'keydown',
        () => {
          const t = performance.now()
          requestAnimationFrame(() => {
            const drawn = new MessageChannel()
            drawn.port1.onmessage = () => keys.push(performance.now() - t)
            drawn.port2.postMessage(0)
          })
        },
        true,
      )
      Object.assign(globalThis, { keys })
    })
    for (let i = 0; i < 100; i++) {
      await a.type('x')
      await a.do(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))))
    }
    const keyToFrame = p95(await a.do(() => (globalThis as unknown as { keys: number[] }).keys.splice(0)))
    const binding = p95(await a.do(() => ed.spent.write.splice(0)))
    for (let i = 0; i < 100; i++) {
      await b.type('y')
      await room.sync(b)
      await room.sync(a)
    }
    const remote = p95(await a.do(() => ed.spent.receive.splice(0)))
    const paste = await a.do(
      (text) => {
        const t = performance.now()
        ed.paste({ 'text/plain': text })
        return performance.now() - t
      },
      Array.from({ length: 1000 }, (_, i) => `p${i} ${PROSE}`).join('\n'),
    )
    const allToList = await a.do(() => {
      ed.editor.commands.selectAll()
      const t = performance.now()
      ed.editor.commands.toggleKind('bullet')
      return performance.now() - t
    })
    await room.settle()
    const round = (ms: number) => Math.round(ms * 10) / 10
    console.log(
      browser.browserType().name(),
      size,
      'lines, ms:',
      JSON.stringify({
        keyToFrame: round(keyToFrame),
        binding: round(binding),
        remote: round(remote),
        paste1000Lines: round(paste),
        allToList: round(allToList),
      }),
    )
    if (size <= 1000) {
      expect(binding, 'the binding, for 95% of keys').toBeLessThanOrEqual(4)
      expect(remote, 'a remote letter, for 95%').toBeLessThanOrEqual(16)
      expect(keyToFrame, 'from key to frame, for 95%').toBeLessThanOrEqual(50)
    }
    await room.close()
  })
