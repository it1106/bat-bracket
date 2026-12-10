/** Free-form answers run after the webhook has returned. They are tracked here
 *  (not in the route module, which Next.js allows only route exports) so the
 *  in-flight cap can be enforced and tests can wait for them. */
const pending = new Set<Promise<void>>()

export function inFlight(): number {
  return pending.size
}

/** Starts a job in the background. Its errors are swallowed. */
export function runInBackground(start: () => Promise<void>): void {
  const job: Promise<void> = start().catch(() => {}).finally(() => { pending.delete(job) })
  pending.add(job)
}

/** Resolves once every background job has settled. */
export async function __settleLineWorkForTesting(): Promise<void> {
  while (pending.size) await Promise.allSettled(Array.from(pending))
}
