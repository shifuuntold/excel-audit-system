// Per-user rate limits for the AI endpoint.
// =====================================================================
// WHY THESE NUMBERS (judgement; there is no usage data yet, so they are
// deliberately modest and configurable):
//   query         20 per 10 min  A supervisor asking follow-up questions
//                                rarely exceeds a few per minute. One
//                                question costs up to 4 model calls (router
//                                + answer, each with at most one correction
//                                retry), so the worst case is 80 model calls
//                                per user per 10 minutes.
//   weekly_brief   5 per hour    Heavy request, rarely repeated.
//   full_report   10 per hour    Generated per area/period, occasionally
//                                regenerated.
// Override with AI_RATE_LIMIT_QUERY / _WEEKLY_BRIEF / _FULL_REPORT as
// "<requests>/<window seconds>", e.g. "30/600". Invalid values are ignored.
// If the limiter itself cannot be reached the request is refused (fail
// closed): an outage must not become an uncapped bill.
// =====================================================================

import type { Mode } from "./auth.ts";

export interface Limit { limit: number; windowSeconds: number }

export const DEFAULT_LIMITS: Record<Mode, Limit> = {
  query: { limit: 20, windowSeconds: 600 },
  weekly_brief: { limit: 5, windowSeconds: 3600 },
  full_report: { limit: 10, windowSeconds: 3600 },
};

export function parseLimit(raw: string | undefined | null, fallback: Limit): Limit {
  const m = /^(\d{1,4})\/(\d{1,6})$/.exec(raw ?? "");
  if (!m) return fallback;
  const [limit, windowSeconds] = [Number(m[1]), Number(m[2])];
  return limit >= 1 && windowSeconds >= 1 ? { limit, windowSeconds } : fallback;
}

export function resolveLimits(env: (key: string) => string | undefined): Record<Mode, Limit> {
  return {
    query: parseLimit(env("AI_RATE_LIMIT_QUERY"), DEFAULT_LIMITS.query),
    weekly_brief: parseLimit(env("AI_RATE_LIMIT_WEEKLY_BRIEF"), DEFAULT_LIMITS.weekly_brief),
    full_report: parseLimit(env("AI_RATE_LIMIT_FULL_REPORT"), DEFAULT_LIMITS.full_report),
  };
}

export type RateDecision =
  | { allowed: true; used: number; limit: number }
  | { allowed: false; status: 429 | 503; error: string; retryAfterSeconds?: number };

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;

export async function checkRateLimit(rpc: Rpc, userId: string, mode: Mode, limits: Record<Mode, Limit> = DEFAULT_LIMITS): Promise<RateDecision> {
  const { limit, windowSeconds } = limits[mode];
  let res: { data: unknown; error: unknown };
  try {
    res = await rpc("ai_rate_limit_check", { p_user: userId, p_mode: mode, p_limit: limit, p_window_seconds: windowSeconds });
  } catch {
    return { allowed: false, status: 503, error: "The AI assistant is temporarily unavailable. Please try again shortly." };
  }
  const d = res.data as { allowed?: unknown; used?: unknown; retry_after_seconds?: unknown } | null;
  if (res.error || !d || typeof d.allowed !== "boolean") {
    return { allowed: false, status: 503, error: "The AI assistant is temporarily unavailable. Please try again shortly." };
  }
  if (!d.allowed) {
    const wait = typeof d.retry_after_seconds === "number" ? d.retry_after_seconds : windowSeconds;
    return { allowed: false, status: 429, retryAfterSeconds: wait, error: `You have reached the limit for this feature. Please try again in about ${Math.max(1, Math.ceil(wait / 60))} minute(s).` };
  }
  return { allowed: true, used: Number(d.used), limit };
}
