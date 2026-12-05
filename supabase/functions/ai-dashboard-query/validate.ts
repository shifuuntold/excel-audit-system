// Strict validation of the AI endpoint's request body.
// Nothing reaches the database, the rate limiter or the model until this
// has passed. Unknown fields are rejected, not ignored.

import type { Mode } from "./auth.ts";

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_QUESTION_CHARS = 500;
export const MAX_RANGE_DAYS = 366;
export const MAX_HISTORY_TURNS = 4;
export const MAX_HISTORY_CHARS = 1000;

const ALLOWED_KEYS: Record<Mode, readonly string[]> = {
  query: ["mode", "question", "startDate", "endDate", "history"],
  weekly_brief: ["mode", "startDate", "endDate"],
  full_report: ["mode", "startDate", "endDate", "areaId"],
};

export interface ValidRequest {
  mode: Mode;
  question?: string;
  startDate: string | null;
  endDate: string | null;
  history?: Array<{ question: string; answer: string }>;
  areaId?: string;
}

export type Validation = { ok: true; value: ValidRequest } | { ok: false; status: 400 | 413; error: string };

const bad = (error: string): Validation => ({ ok: false, status: 400, error });
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in YYYY-MM-DD form, or null. */
export function parseIsoDate(s: unknown): Date | null {
  if (typeof s !== "string") return null;
  const m = DATE_RE.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt : null;
}

export function validateRequest(raw: unknown, mode: Mode, now: Date = new Date()): Validation {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("The request must be a JSON object.");
  const body = raw as Record<string, unknown>;

  const unknown = Object.keys(body).filter((k) => !ALLOWED_KEYS[mode].includes(k));
  if (unknown.length) return bad(`Unexpected field(s): ${unknown.slice(0, 5).join(", ")}.`);

  // ---- dates (query and weekly_brief) ----
  let startDate: string | null = null;
  let endDate: string | null = null;
  {
    const hasStart = body.startDate !== undefined && body.startDate !== null;
    const hasEnd = body.endDate !== undefined && body.endDate !== null;
    // reports may be filtered by one bound (the report page allows it); questions and briefs need both or neither
    if (mode !== "full_report" && hasStart !== hasEnd) return bad("Provide both startDate and endDate, or neither.");
    const s = hasStart ? parseIsoDate(body.startDate) : null;
    const e = hasEnd ? parseIsoDate(body.endDate) : null;
    if ((hasStart && !s) || (hasEnd && !e)) return bad("Dates must be real calendar dates in YYYY-MM-DD format.");
    if (s && e) {
      if (s > e) return bad("startDate must not be after endDate.");
      const days = Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1;
      if (days > MAX_RANGE_DAYS) return bad(`The date range must not exceed ${MAX_RANGE_DAYS} days.`);
    }
    if (e) {
      const tomorrow = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
      if (e > tomorrow) return bad("endDate must not be in the future.");
    }
    if (hasStart) startDate = body.startDate as string;
    if (hasEnd) endDate = body.endDate as string;
  }

  if (mode === "weekly_brief") return { ok: true, value: { mode, startDate, endDate } };

  if (mode === "full_report") {
    // The server fetches the audits and computes every figure itself; the caller only chooses filters.
    let areaId: string | undefined;
    if (body.areaId !== undefined && body.areaId !== null) {
      if (typeof body.areaId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.areaId)) return bad("areaId is not valid.");
      areaId = body.areaId;
    }
    return { ok: true, value: { mode, startDate, endDate, areaId } };
  }

  // ---- query ----
  if (typeof body.question !== "string") return bad("A question is required.");
  const question = body.question.trim();
  if (!question) return bad("A question is required.");
  if (question.length > MAX_QUESTION_CHARS) return bad(`Please keep the question under ${MAX_QUESTION_CHARS} characters.`);

  let history: ValidRequest["history"];
  if (body.history !== undefined) {
    if (!Array.isArray(body.history) || body.history.length > MAX_HISTORY_TURNS) return bad(`history must be a list of at most ${MAX_HISTORY_TURNS} turns.`);
    history = [];
    for (const t of body.history) {
      const turn = t as Record<string, unknown> | null;
      if (!turn || typeof turn.question !== "string" || typeof turn.answer !== "string"
        || turn.question.length > MAX_HISTORY_CHARS || turn.answer.length > MAX_HISTORY_CHARS) {
        return bad("Each history turn needs a short question and answer.");
      }
      history.push({ question: turn.question, answer: turn.answer });
    }
  }
  return { ok: true, value: { mode, question, startDate, endDate, history } };
}

/** Rejects oversized bodies before parsing. */
export function checkBodySize(text: string, contentLength: string | null): { ok: true } | { ok: false; status: 413; error: string } {
  const declared = contentLength ? Number(contentLength) : 0;
  if (declared > MAX_BODY_BYTES || text.length > MAX_BODY_BYTES) return { ok: false, status: 413, error: "The request is too large." };
  return { ok: true };
}
