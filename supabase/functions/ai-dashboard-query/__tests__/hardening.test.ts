// deno-lint-ignore-file no-explicit-any
import { describe, it, expect, vi } from "vitest";
import { MAX_BODY_BYTES, checkBodySize, parseIsoDate, validateRequest } from "../validate.ts";
import { DEFAULT_LIMITS, checkRateLimit, parseLimit, resolveLimits } from "../rateLimit.ts";
import { GeminiError, callGemini, resolveModel, DEFAULT_MODEL } from "../gemini.ts";
import { toSafeError } from "../errors.ts";
import { formatEvent, redact } from "../log.ts";

const NOW = new Date("2026-12-03T10:00:00Z");
const v = (body: any, mode: any = "query") => validateRequest(body, mode, NOW);

describe("request validation", () => {
  it("accepts a valid question with dates", () => {
    const r = v({ mode: "query", question: " What needs attention? ", startDate: "2026-11-01", endDate: "2026-11-07" });
    expect(r).toMatchObject({ ok: true, value: { question: "What needs attention?", startDate: "2026-11-01", endDate: "2026-11-07" } });
  });
  it("accepts a question with no dates", () => {
    expect(v({ mode: "query", question: "How are we doing?" })).toMatchObject({ ok: true, value: { startDate: null, endDate: null } });
  });
  it("rejects malformed and impossible dates", () => {
    for (const d of ["2026-13-01", "2026-02-30", "11/01/2026", "2026-1-1", "yesterday", "1999-01-01", "2101-01-01", 20261101, ""]) {
      expect(v({ mode: "query", question: "x", startDate: d, endDate: "2026-11-07" }).ok, String(d)).toBe(false);
    }
  });
  it("rejects a start after the end, a missing half, a future end and an overlong range", () => {
    expect(v({ mode: "query", question: "x", startDate: "2026-11-08", endDate: "2026-11-07" }).ok).toBe(false);
    expect(v({ mode: "query", question: "x", startDate: "2026-11-01" }).ok).toBe(false);
    expect(v({ mode: "query", question: "x", startDate: "2026-12-01", endDate: "2026-12-20" }).ok).toBe(false);
    expect(v({ mode: "query", question: "x", startDate: "2025-01-01", endDate: "2026-11-01" }).ok).toBe(false);
  });
  it("accepts a range of exactly 366 days", () => {
    expect(v({ mode: "query", question: "x", startDate: "2025-11-01", endDate: "2026-11-01" }).ok).toBe(true);
  });
  it("rejects empty, missing, non-string and oversized questions", () => {
    for (const q of [undefined, "", "   ", 5, null, "a".repeat(501)]) expect(v({ mode: "query", question: q }).ok).toBe(false);
  });
  it("rejects unknown fields, including a client-supplied role", () => {
    const r = v({ mode: "query", question: "x", role: "admin", isAdmin: true });
    expect(r.ok).toBe(false);
    expect((r as any).error).toMatch(/role/);
  });
  it("rejects non-objects", () => {
    for (const b of [null, [], "x", 5]) expect(v(b).ok).toBe(false);
  });
  it("limits history length and size", () => {
    expect(v({ mode: "query", question: "x", history: Array(5).fill({ question: "a", answer: "b" }) }).ok).toBe(false);
    expect(v({ mode: "query", question: "x", history: [{ question: "a", answer: "b".repeat(1001) }] }).ok).toBe(false);
    expect(v({ mode: "query", question: "x", history: [{ question: "a" }] }).ok).toBe(false);
    expect(v({ mode: "query", question: "x", history: [{ question: "a", answer: "b" }] }).ok).toBe(true);
  });
  it("brief mode takes only dates", () => {
    expect(v({ mode: "weekly_brief", question: "x" }, "weekly_brief").ok).toBe(false);
    expect(v({ mode: "weekly_brief", startDate: "2026-11-01", endDate: "2026-11-07" }, "weekly_brief").ok).toBe(true);
  });
  it("report mode takes filters only: a client can no longer supply figures", () => {
    for (const body of [
      { mode: "full_report", reportData: { totalOutlets: 500 } },
      { mode: "full_report", totalOutlets: 500 },
      { mode: "full_report", productPenetration: [] },
      { mode: "full_report", role: "admin" },
    ]) {
      const r = v(body, "full_report");
      expect(r.ok, JSON.stringify(body)).toBe(false);
    }
    expect(v({ mode: "full_report" }, "full_report")).toMatchObject({ ok: true, value: { startDate: null, endDate: null } });
    expect(v({ mode: "full_report", startDate: "2026-11-01", endDate: "2026-11-07", areaId: "a1b2-C3_d4" }, "full_report")).toMatchObject({ ok: true, value: { areaId: "a1b2-C3_d4" } });
  });
  it("report filters: one-sided dates are allowed (as on the report page); bad dates and area ids are not", () => {
    expect(v({ mode: "full_report", startDate: "2026-11-01" }, "full_report").ok).toBe(true);
    expect(v({ mode: "full_report", endDate: "2026-11-07" }, "full_report").ok).toBe(true);
    expect(v({ mode: "full_report", startDate: "2026-02-30" }, "full_report").ok).toBe(false);
    expect(v({ mode: "full_report", startDate: "2026-11-08", endDate: "2026-11-07" }, "full_report").ok).toBe(false);
    for (const id of ["", "a b", "x".repeat(65), "1; drop table audits", "../x", 5, { $ne: 1 }]) {
      expect(v({ mode: "full_report", areaId: id }, "full_report").ok, String(id)).toBe(false);
    }
  });
  it("parseIsoDate accepts only real dates", () => {
    expect(parseIsoDate("2024-02-29")).not.toBeNull();
    expect(parseIsoDate("2025-02-29")).toBeNull();
  });
  it("rejects oversized bodies", () => {
    expect(checkBodySize("x".repeat(MAX_BODY_BYTES + 1), null).ok).toBe(false);
    expect(checkBodySize("{}", String(MAX_BODY_BYTES + 1)).ok).toBe(false);
    expect(checkBodySize("{}", "2").ok).toBe(true);
  });
});

describe("rate limiting", () => {
  const rpc = (data: any, error: any = null) => async () => ({ data, error });
  it("allows a request under the limit", async () => {
    const r = await checkRateLimit(rpc({ allowed: true, used: 3, limit: 20, retry_after_seconds: 0 }), "u", "query");
    expect(r).toEqual({ allowed: true, used: 3, limit: 20 });
  });
  it("refuses over the limit with 429 and a wait time", async () => {
    const r = await checkRateLimit(rpc({ allowed: false, used: 20, limit: 20, retry_after_seconds: 130 }), "u", "query");
    expect(r).toMatchObject({ allowed: false, status: 429, retryAfterSeconds: 130 });
    expect((r as any).error).toMatch(/3 minute/);
  });
  it("FAILS CLOSED when the limiter errors, throws or answers nonsense", async () => {
    expect(await checkRateLimit(rpc(null, { message: "db down" }), "u", "query")).toMatchObject({ allowed: false, status: 503 });
    expect(await checkRateLimit(async () => { throw new Error("x"); }, "u", "query")).toMatchObject({ allowed: false, status: 503 });
    expect(await checkRateLimit(rpc({ nope: 1 }), "u", "query")).toMatchObject({ allowed: false, status: 503 });
  });
  it("sends the mode-specific limit to the database", async () => {
    const seen: any[] = [];
    await checkRateLimit(async (n, a) => { seen.push([n, a]); return { data: { allowed: true, used: 1 }, error: null }; }, "u1", "full_report");
    expect(seen[0]).toEqual(["ai_rate_limit_check", { p_user: "u1", p_mode: "full_report", p_limit: 10, p_window_seconds: 3600 }]);
  });
  it("limits can be overridden by configuration; invalid values are ignored", () => {
    expect(parseLimit("30/600", DEFAULT_LIMITS.query)).toEqual({ limit: 30, windowSeconds: 600 });
    for (const bad of ["abc", "0/600", "30/0", "30", "-1/5", "", undefined]) expect(parseLimit(bad as any, DEFAULT_LIMITS.query)).toEqual(DEFAULT_LIMITS.query);
    expect(resolveLimits((k) => (k === "AI_RATE_LIMIT_QUERY" ? "5/60" : undefined)).query).toEqual({ limit: 5, windowSeconds: 60 });
  });
});

describe("Gemini client: retries, timeouts, safe errors", () => {
  const ok = (text = "{}") => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
  const status = (s: number, headers: Record<string, string> = {}) => new Response(JSON.stringify({ error: { message: "secret provider detail" } }), { status: s, headers });
  const noSleep = vi.fn(async () => {});

  it("returns the text on success and sends JSON mode, model in the URL and key in a header", async () => {
    const f = vi.fn(async () => ok("hello"));
    const t = await callGemini("KEY123", "prompt", { fetchImpl: f as any, model: "gemini-test-1" });
    expect(t).toBe("hello");
    const [url, init] = f.mock.calls[0] as any;
    expect(url).toContain("models/gemini-test-1:generateContent");
    expect(url).not.toContain("KEY123");
    expect(init.headers["x-goog-api-key"]).toBe("KEY123");
    expect(JSON.parse(init.body).generationConfig.responseMimeType).toBe("application/json");
  });
  it("retries a 429 and then succeeds", async () => {
    const f = vi.fn().mockResolvedValueOnce(status(429)).mockResolvedValueOnce(ok("fine"));
    noSleep.mockClear();
    expect(await callGemini("k", "p", { fetchImpl: f as any, sleep: noSleep })).toBe("fine");
    expect(f).toHaveBeenCalledTimes(2);
    expect(noSleep).toHaveBeenCalledTimes(1);
  });
  it("gives up after the bounded number of attempts on a persistent 503", async () => {
    const f = vi.fn(async () => status(503));
    await expect(callGemini("k", "p", { fetchImpl: f as any, sleep: noSleep, maxRetries: 2 })).rejects.toMatchObject({ kind: "unavailable", status: 503 });
    expect(f).toHaveBeenCalledTimes(3);
  });
  it("does NOT retry client errors (400, 401, 403)", async () => {
    for (const s of [400, 401, 403]) {
      const f = vi.fn(async () => status(s));
      await expect(callGemini("k", "p", { fetchImpl: f as any, sleep: noSleep })).rejects.toMatchObject({ kind: "client_error" });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
  it("treats an abort as a timeout and a network failure as unavailable, both retried", async () => {
    const abort = vi.fn(async () => { const e: any = new Error("aborted"); e.name = "AbortError"; throw e; });
    await expect(callGemini("k", "p", { fetchImpl: abort as any, sleep: noSleep })).rejects.toMatchObject({ kind: "timeout" });
    expect(abort).toHaveBeenCalledTimes(3);
    const net = vi.fn(async () => { throw new TypeError("fetch failed"); });
    await expect(callGemini("k", "p", { fetchImpl: net as any, sleep: noSleep })).rejects.toMatchObject({ kind: "unavailable" });
  });
  it("an empty or malformed response is a bad_response and is not retried here", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }));
    await expect(callGemini("k", "p", { fetchImpl: f as any, sleep: noSleep })).rejects.toMatchObject({ kind: "bad_response" });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("the error carries no key or provider detail in its message", async () => {
    const f = vi.fn(async () => status(400));
    try { await callGemini("KEY123", "p", { fetchImpl: f as any }); } catch (e: any) {
      expect(e.message).not.toMatch(/KEY123|secret provider detail/);
      expect(e.details).toBeTruthy(); // kept for the server log only
    }
  });
  it("model selection: valid ids pass, anything else falls back to the default", () => {
    expect(resolveModel("gemini-2.5-flash")).toBe("gemini-2.5-flash");
    for (const bad of ["", undefined, null, "gpt-4", "gemini-../../x", "gemini- spaced", "GEMINI-X"]) expect(resolveModel(bad as any)).toBe(DEFAULT_MODEL);
  });
});

describe("safe errors and logging", () => {
  it("never exposes provider, database or internal detail", () => {
    const cases: Array<[unknown, number]> = [
      [new GeminiError("timeout"), 504], [new GeminiError("rate_limited", 429), 503], [new GeminiError("unavailable", 500), 503],
      [new GeminiError("client_error", 403, { secret: "x" }), 502], [new GeminiError("bad_response"), 502],
      [new Error("Database function get_ai_x failed: relation \"audit_submissions\" does not exist"), 502],
      [new Error("TypeError: cannot read property of undefined at /var/task/index.ts:42"), 500],
    ];
    for (const [e, status] of cases) {
      const s = toSafeError(e, "ref123");
      expect(s.status).toBe(status);
      expect(s.error).not.toMatch(/relation|audit_submissions|index\.ts|secret|get_ai_x/);
    }
    expect(toSafeError(new Error("x"), "ref123").error).toMatch(/ref123/);
  });
  it("log redaction removes credentials but keeps useful fields", () => {
    const line = formatEvent("info", "ai_request", { user_id: "u1", mode: "query", authorization: "Bearer abc", SUPABASE_SERVICE_ROLE_KEY: "k", nested: { api_key: "k2", ok: 1 }, status: 200 });
    expect(line).not.toMatch(/Bearer abc|"k"|"k2"/);
    const parsed = JSON.parse(line);
    expect(parsed).toMatchObject({ event: "ai_request", user_id: "u1", mode: "query", status: 200, nested: { ok: 1 } });
    expect(redact({ token: "t" })).toEqual({ token: "[redacted]" });
  });
  it("long strings are truncated in logs", () => {
    expect((redact("x".repeat(1000)) as string).length).toBeLessThan(400);
  });
});
