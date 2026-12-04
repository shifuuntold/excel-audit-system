import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { callGemini, extractJson, isReportFindingsShape, resolveModel } from "./gemini.ts";
import { fetchData } from "./dataFetch.ts";
import { authorize } from "./auth.ts";
import { answerQuestion, buildBrief } from "./pipeline.ts";
import { buildReportFindingsPrompt, finalizeReportFindings, prepareReportInput } from "./report.ts";
import { readMinAudits } from "./guard.ts";
import { checkBodySize, validateRequest } from "./validate.ts";
import { checkRateLimit, resolveLimits } from "./rateLimit.ts";
import { toSafeError } from "./errors.ts";
import { logEvent } from "./log.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...corsHeaders, "Content-Type": "application/json", ...extra } });

const env = (k: string) => Deno.env.get(k);
const GEMINI_API_KEY = env("GEMINI_API_KEY");
const GEMINI_MODEL = resolveModel(env("GEMINI_MODEL"));
const SUPABASE_URL = env("SUPABASE_URL")!;
// SERVER-SIDE ONLY. This key bypasses row-level security, so no request
// reaches a database call before authorize() has succeeded.
const SERVICE_ROLE_KEY = env("SUPABASE_SERVICE_ROLE_KEY")!;
const MIN_AUDITS = readMinAudits(env("AI_MIN_AUDITS"));
const LIMITS = resolveLimits(env);

const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ success: false, error: "Method not allowed." }, 405);

  const requestId = crypto.randomUUID().slice(0, 8);
  const started = Date.now();
  const ctx: Record<string, unknown> = { request_id: requestId, model: GEMINI_MODEL };
  const done = (body: Record<string, unknown>, status: number, extra: Record<string, string> = {}) => {
    const out = JSON.stringify(body);
    logEvent(status >= 500 ? "error" : status >= 400 ? "warn" : "info", "ai_request", {
      ...ctx, status, duration_ms: Date.now() - started, out_bytes: out.length,
      verification: (body.verification as { status?: string } | undefined)?.status,
    });
    return reply(body, status, extra);
  };

  try {
    // 1. size, then parse
    const text = await req.text();
    const size = checkBodySize(text, req.headers.get("content-length"));
    if (!size.ok) return done({ success: false, error: size.error }, size.status);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text);
    } catch {
      return done({ success: false, error: "Request body must be JSON." }, 400);
    }
    ctx.in_bytes = text.length;

    // 2. who is calling, and may they use this mode? Nothing privileged runs first.
    const decision = await authorize(req.headers.get("Authorization"), body?.mode, {
      getUser: async (token) => {
        const { data, error } = await supabase.auth.getUser(token);
        return error || !data?.user ? null : { id: data.user.id };
      },
      getRole: async (userId) => {
        const { data } = await supabase.from("profiles").select("role").eq("id", userId).maybeSingle();
        return data?.role ?? null;
      },
    });
    if (!decision.allowed) {
      ctx.denied = decision.status;
      return done({ success: false, error: decision.error }, decision.status);
    }
    Object.assign(ctx, { user_id: decision.userId, role: decision.role, mode: decision.mode });

    // 3. strict validation of everything the caller sent
    const valid = validateRequest(body, decision.mode);
    if (!valid.ok) return done({ success: false, error: valid.error }, valid.status);
    const v = valid.value;

    // 4. per-user rate limit (fails closed)
    const rate = await checkRateLimit((name, args) => supabase.rpc(name, args), decision.userId, decision.mode, LIMITS);
    if (!rate.allowed) {
      return done({ success: false, error: rate.error }, rate.status, rate.retryAfterSeconds ? { "Retry-After": String(rate.retryAfterSeconds) } : {});
    }

    if (!GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is not configured");
    const log = (message: string, detail?: unknown) => logEvent("warn", "ai_pipeline", { request_id: requestId, message, detail: typeof detail === "string" ? detail : detail === undefined ? undefined : JSON.stringify(detail).slice(0, 500) });
    const deps = {
      llm: (prompt: string) => callGemini(GEMINI_API_KEY, prompt, { model: GEMINI_MODEL }),
      fetchData: (queryType: Parameters<typeof fetchData>[0]["queryType"], startDate: string | null, endDate: string | null) =>
        fetchData({ supabase, queryType, startDate, endDate, onError: log }),
      minAudits: MIN_AUDITS,
      log,
    };

    if (v.mode === "weekly_brief") {
      const r = await buildBrief({ startDate: v.startDate, endDate: v.endDate }, deps);
      return done(r.body, r.status);
    }

    if (v.mode === "full_report") {
      const prepared = prepareReportInput(v.reportData);
      if (!prepared) return done({ success: false, error: "reportData is required for full_report mode" }, 400);
      const raw = await callGemini(GEMINI_API_KEY, buildReportFindingsPrompt(prepared.input), { model: GEMINI_MODEL });
      const findings = extractJson<{ key_observations: string[]; retailer_feedback: string[]; recommendations: string[] }>(raw, isReportFindingsShape);
      const final = finalizeReportFindings(
        { key_observations: findings.key_observations || [], retailer_feedback: findings.retailer_feedback || [], recommendations: findings.recommendations || [] },
        prepared.input,
      );
      return done({ success: true, mode: "full_report", ...final, redactions: prepared.redactions }, 200);
    }

    const r = await answerQuestion({ question: v.question, startDate: v.startDate, endDate: v.endDate, history: v.history }, deps);
    ctx.query_type = r.body.queryType;
    return done(r.body, r.status);
  } catch (error) {
    // detail goes to the log with a reference id; the user gets a safe message
    const safe = toSafeError(error, requestId);
    ctx.error_kind = safe.kind;
    logEvent("error", "ai_exception", { request_id: requestId, kind: safe.kind, message: error instanceof Error ? error.message.slice(0, 300) : "unknown" });
    return done({ success: false, error: safe.error }, safe.status);
  }
});
