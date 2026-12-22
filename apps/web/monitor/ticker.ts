// The checker's clock: one SQLite Durable Object (TickerDO, exported from
// worker.ts and bound as TICKER) whose alarm runs the checks every minute.
//
// Why not a Cron Trigger: Workers Free allows five per ACCOUNT, across every
// Worker and every environment, so one trigger inherited by stage and prod was
// two of the five every product in the account shares. An alarm costs none.
//
// The alarm sets the next alarm BEFORE it runs the checks, so a run that
// throws cannot stop the chain. The Worker's fetch starts the chain
// (maybeEnsureTicker): at most once per isolate every ten minutes, after the
// response. The deploy's smoke requests the page, so a deploy starts it; an
// alarm survives redeploys.

export const TICKER_NAME = 'ticker'
export const TICKER_ORIGIN = 'https://ticker.internal'
export const ENSURE_PATH = '/ensure'
/** An alarm this far in the past is treated as lost and set again. */
export const STALE_MS = 10 * 60_000
/** How often one isolate asks the ticker to make sure its alarm is set. */
export const ENSURE_EVERY_MS = 10 * 60_000
/** What the checker's `scheduled` handler is told fired. */
export const TICK_CRON = '* * * * *'

const MINUTE_MS = 60_000

/** The start of the next minute, strictly after `nowMs`. */
export function nextMinute(nowMs: number): number {
  return Math.floor(nowMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS
}

type AlarmStorage = Pick<DurableObjectStorage, 'getAlarm' | 'setAlarm'>

/** Set the alarm unless a live one is already set. Idempotent. */
export async function ensureAlarm(
  storage: AlarmStorage,
  nowMs: number
): Promise<{ started: boolean; nextRunAt: number }> {
  const current = await storage.getAlarm()
  if (current !== null && current >= nowMs - STALE_MS) return { started: false, nextRunAt: current }
  const nextRunAt = nextMinute(nowMs)
  await storage.setAlarm(nextRunAt)
  return { started: true, nextRunAt }
}

/**
 * One alarm: schedule the next minute, then run the checks. Never rejects — a
 * rejected alarm is retried by the runtime, which would run the checks twice
 * — so a failure is logged instead.
 */
export async function tick(storage: AlarmStorage, nowMs: number, run: () => Promise<void>): Promise<void> {
  await storage.setAlarm(nextMinute(nowMs))
  try {
    await run()
  } catch (error) {
    console.error(`ticker: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** The Durable Object's one route: start the clock. */
export async function tickerFetch(storage: AlarmStorage, request: Request): Promise<Response> {
  if (request.method === 'POST' && new URL(request.url).pathname === ENSURE_PATH) {
    return Response.json(await ensureAlarm(storage, Date.now()))
  }
  return new Response('not found', { status: 404 })
}

let lastEnsuredAt = 0

/** Ask the ticker to make sure its alarm is set, at most once per interval per isolate. */
export function maybeEnsureTicker(
  env: { TICKER?: DurableObjectNamespace },
  ctx: Pick<ExecutionContext, 'waitUntil'>,
  nowMs = Date.now()
): boolean {
  const ns = env.TICKER
  if (!ns || nowMs - lastEnsuredAt < ENSURE_EVERY_MS) return false
  lastEnsuredAt = nowMs
  ctx.waitUntil(
    ns
      .get(ns.idFromName(TICKER_NAME))
      .fetch(`${TICKER_ORIGIN}${ENSURE_PATH}`, { method: 'POST' })
      .then((res) => {
        if (!res.ok) console.warn(`ticker: ensure answered ${res.status}`)
      })
      .catch((error: unknown) => {
        console.warn(`ticker: ensure failed: ${error instanceof Error ? error.message : String(error)}`)
      })
  )
  return true
}

/** Test-only: forget the last ensure. */
export function __resetTickerForTest(): void {
  lastEnsuredAt = 0
}
