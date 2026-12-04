// Gemini client: bounded retries, timeouts, safe typed errors.
// =====================================================================
// MODEL: the model name comes from the GEMINI_MODEL environment variable
// (validated below) and falls back to the model the project already used.
// It was NOT changed here: no evaluation has been run that would justify a
// change. Whether this model suits structured output, cost and latency is
// not verified; docs/AI_EVALUATION.md describes how to compare models.
//
// STRUCTURED OUTPUT: requests ask for application/json
// (responseMimeType). A response SCHEMA is deliberately not sent, because
// support for it by this model has not been verified against the live API;
// the shape is checked in code instead (guard.ts, extractJson validators).
// =====================================================================

export const DEFAULT_MODEL = "gemini-3.1-flash-lite";
export const GENERATION_CONFIG = { responseMimeType: "application/json", temperature: 0.2 } as const;

/** Accepts only plain Gemini model identifiers; anything else falls back to the default. */
export function resolveModel(value: string | undefined | null): string {
  return value && /^gemini-[a-z0-9][a-z0-9.\-]{1,60}$/.test(value) ? value : DEFAULT_MODEL;
}

export type GeminiErrorKind = "timeout" | "rate_limited" | "unavailable" | "client_error" | "bad_response";

/** `details` is for server logs only and must never be sent to a user. */
export class GeminiError extends Error {
  constructor(public kind: GeminiErrorKind, public status?: number, public details?: unknown) {
    super(`Gemini request failed (${kind}${status ? ` ${status}` : ""})`);
    this.name = "GeminiError";
  }
  get retryable() { return this.kind === "timeout" || this.kind === "rate_limited" || this.kind === "unavailable"; }
}

export interface GeminiOptions {
  model?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function classify(status: number): GeminiErrorKind {
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  return "client_error"; // 400/401/403/404: retrying cannot help
}

/**
 * Calls Gemini with one text prompt and returns the response text.
 * Retries only transient failures (timeout, 429, 5xx, network error), at
 * most `maxRetries` times with exponential backoff; everything else fails at once.
 */
export async function callGemini(apiKey: string, prompt: string, opts: GeminiOptions = {}): Promise<string> {
  const model = opts.model ?? DEFAULT_MODEL;
  const doFetch = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? wait;
  const maxRetries = opts.maxRetries ?? 2;
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  let lastError: GeminiError | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: GENERATION_CONFIG }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const details = await response.json().catch(() => null);
        lastError = new GeminiError(classify(response.status), response.status, details);
        const retryAfter = Number(response.headers?.get?.("retry-after"));
        if (!lastError.retryable || attempt === maxRetries) throw lastError;
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : 500 * 2 ** attempt + Math.floor(Math.random() * 250));
        continue;
      }
      const payload = await response.json();
      const text = payload?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (typeof text !== "string" || !text.trim()) throw new GeminiError("bad_response", response.status);
      return text;
    } catch (e) {
      if (e instanceof GeminiError && !e.retryable) throw e;
      if (e instanceof GeminiError && attempt === maxRetries) throw e;
      if (!(e instanceof GeminiError)) {
        const aborted = (e as { name?: string })?.name === "AbortError";
        lastError = new GeminiError(aborted ? "timeout" : "unavailable", undefined, String((e as Error)?.message ?? e));
        if (attempt === maxRetries) throw lastError;
        await sleep(500 * 2 ** attempt + Math.floor(Math.random() * 250));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError ?? new GeminiError("unavailable");
}

/**
 * Extracts a JSON object from Gemini's text output.
 *
 * The original version of this function did
 *   text.replace(/json/g, "").replace(//g, "")
 * — the second replace was an empty regex (matched nothing, a typo for a
 * ```-fence stripper), and the first one blindly deleted every occurrence
 * of the literal word "json" anywhere in the text, including inside the
 * answer content itself. That's a real, silent-corruption bug: if Gemini's
 * answer ever legitimately contained the word "json" (e.g. "the audit data
 * export is in json format"), this would mangle it and could break
 * JSON.parse in subtler cases too.
 *
 * This version only strips a leading/trailing ```-style fence and then
 * extracts the first balanced {...} block, which is far more robust to
 * whatever formatting Gemini decides to wrap the JSON in.
 */
export function extractJson<T = unknown>(text: string, validate?: (value: unknown) => value is T): T {
  let cleaned = text.trim();

  // Strip a markdown code fence if present (```json ... ``` or ``` ... ```)
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();

  // If there is still prose around the JSON, take the first {...} block.
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    console.error("Failed to parse Gemini JSON output:", cleaned.slice(0, 500));
    throw new Error("The AI returned a response we couldn't parse. Please try rephrasing your question.");
  }

  // Valid JSON can still have the wrong shape; callers pass a guard for the
  // shape they expect so a malformed reply fails here, not in the UI.
  if (validate && !validate(parsed)) {
    console.error("Gemini JSON output failed shape validation:", cleaned.slice(0, 500));
    throw new Error("The AI returned a response in an unexpected format. Please try rephrasing your question.");
  }
  return parsed as T;
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

export function isReportFindingsShape(v: unknown): v is {
  key_observations: string[]; retailer_feedback: string[]; recommendations: string[];
} {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return isStringArray(o.key_observations ?? []) && isStringArray(o.retailer_feedback ?? []) && isStringArray(o.recommendations ?? []);
}
