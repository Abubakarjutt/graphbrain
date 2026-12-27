const DAY_MS = 24 * 60 * 60 * 1000

/** Runs `job` now and then daily, until the returned function is called. */
export function startDaily(name: string, job: () => Promise<unknown>): () => void {
  const run = () =>
    job().catch((error: unknown) => {
      // The next run catches up.
      console.error(`${name} failed.`, error)
    })
  void run()
  const timer = setInterval(run, DAY_MS)
  return () => clearInterval(timer)
}
