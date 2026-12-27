const DAY_MS = 24 * 60 * 60 * 1000

/** Runs `job` now and then daily, until the returned function is called. */
export const startDaily = (name: string, job: () => Promise<unknown>) => startEvery(DAY_MS, name, job)

/** As startDaily, but this often. While a run is still going on, no other one starts. */
export function startEvery(ms: number, name: string, job: () => Promise<unknown>): () => void {
  let running = false
  const run = async () => {
    if (running) return
    running = true
    try {
      await job()
    } catch (error) {
      // The next run catches up.
      console.error(`${name} failed.`, error)
    } finally {
      running = false
    }
  }
  void run()
  const timer = setInterval(() => void run(), ms)
  return () => clearInterval(timer)
}
