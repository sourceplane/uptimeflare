// The Worker's entry (wrangler `main`). @opennextjs/cloudflare generates a
// worker that exports only `fetch` — the status page and its API. This re-uses
// that handler, the way the adapter's custom-worker howto describes
// (https://opennext.js.org/cloudflare/howtos/custom-worker), and runs
// UptimeFlare's checker (monitor/), which upstream deployed as a second Worker,
// every minute on TickerDO's alarm (monitor/ticker.ts) rather than a Cron
// Trigger. One Worker serves the page and runs the checks, binding one D1. The
// `scheduled` handler is kept, so a Cron Trigger added on a paid account runs
// the same checks.
// @ts-ignore `.open-next/worker.js` is generated at build time
import { default as handler } from './.open-next/worker.js'
import monitor from './monitor'
import { TICK_CRON, maybeEnsureTicker, tick, tickerFetch } from './monitor/ticker'

export class TickerDO implements DurableObject {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: CloudflareEnv
  ) {}

  fetch(request: Request): Promise<Response> {
    return tickerFetch(this.state.storage, request)
  }

  async alarm(): Promise<void> {
    const now = Date.now()
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => this.state.waitUntil(promise),
      passThroughOnException: () => {},
      props: {},
    } as unknown as ExecutionContext
    const controller = { cron: TICK_CRON, scheduledTime: now, noRetry: () => {} } as ScheduledController
    await tick(this.state.storage, now, () => monitor.scheduled(controller, this.env, ctx))
  }
}

const worker = {
  fetch(request: Request, env: CloudflareEnv, ctx: ExecutionContext) {
    maybeEnsureTicker(env, ctx)
    return handler.fetch(request, env, ctx)
  },
  scheduled: monitor.scheduled,
} satisfies ExportedHandler<CloudflareEnv>

export default worker
