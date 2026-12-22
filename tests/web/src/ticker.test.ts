import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENSURE_EVERY_MS,
  STALE_MS,
  TICKER_ORIGIN,
  __resetTickerForTest,
  ensureAlarm,
  maybeEnsureTicker,
  nextMinute,
  tick,
  tickerFetch,
} from "@/monitor/ticker";

// TickerDO is the checker's clock: a Durable Object alarm, no Cron Trigger.
const T0 = Date.parse("2026-12-22T10:17:30Z");

function storage(alarm: number | null = null) {
  const alarms: number[] = [];
  let current = alarm;
  return {
    alarms,
    getAlarm: async () => current,
    setAlarm: async (t: number) => {
      current = t;
      alarms.push(t);
    },
  };
}

describe("ensureAlarm", () => {
  it("sets the alarm for the next minute when none is set, and only once", async () => {
    const s = storage();
    expect(await ensureAlarm(s, T0)).toEqual({ started: true, nextRunAt: Date.parse("2026-12-22T10:18:00Z") });
    expect((await ensureAlarm(s, T0 + 1_000)).started).toBe(false);
    expect(s.alarms).toHaveLength(1);
  });

  it("replaces an alarm long past (a lost chain) but leaves one that is merely due", async () => {
    expect((await ensureAlarm(storage(T0 - STALE_MS - 1), T0)).started).toBe(true);
    expect((await ensureAlarm(storage(T0 - 5_000), T0)).started).toBe(false);
  });
});

describe("tick", () => {
  it("sets the next alarm before running the checks", async () => {
    const s = storage();
    let alarmsWhenRun = -1;
    await tick(s, T0, async () => {
      alarmsWhenRun = s.alarms.length;
    });
    expect(alarmsWhenRun).toBe(1);
    expect(s.alarms).toEqual([nextMinute(T0)]);
  });

  it("a failing run neither rejects nor stops the chain", async () => {
    const s = storage();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(tick(s, T0, async () => Promise.reject(new Error("boom")))).resolves.toBeUndefined();
    expect(s.alarms).toEqual([nextMinute(T0)]);
    expect(error).toHaveBeenCalledWith("ticker: boom");
    error.mockRestore();
  });
});

describe("tickerFetch", () => {
  it("answers ensure, and nothing else", async () => {
    const ok = await tickerFetch(storage(), new Request(`${TICKER_ORIGIN}/ensure`, { method: "POST" }));
    expect(ok.status).toBe(200);
    expect((await tickerFetch(storage(), new Request(`${TICKER_ORIGIN}/ensure`))).status).toBe(404);
    expect((await tickerFetch(storage(), new Request(`${TICKER_ORIGIN}/x`, { method: "POST" }))).status).toBe(404);
  });
});

describe("maybeEnsureTicker", () => {
  beforeEach(() => __resetTickerForTest());

  it("asks the ticker once per interval per isolate, after the response", async () => {
    const calls: string[] = [];
    const TICKER = {
      idFromName: (n: string) => n,
      get: () => ({
        fetch: async (input: RequestInfo | URL) => {
          calls.push(String(input));
          return new Response("{}");
        },
      }),
    } as unknown as DurableObjectNamespace;
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
    expect(maybeEnsureTicker({ TICKER }, ctx, T0)).toBe(true);
    expect(maybeEnsureTicker({ TICKER }, ctx, T0 + ENSURE_EVERY_MS - 1)).toBe(false);
    expect(maybeEnsureTicker({ TICKER }, ctx, T0 + ENSURE_EVERY_MS)).toBe(true);
    await Promise.all(pending);
    expect(calls).toEqual([`${TICKER_ORIGIN}/ensure`, `${TICKER_ORIGIN}/ensure`]);
  });

  it("does nothing without a TICKER binding (next dev, local)", () => {
    expect(maybeEnsureTicker({}, { waitUntil: () => {} }, T0)).toBe(false);
  });
});
