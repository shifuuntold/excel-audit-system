// Maps internal failures to safe messages. Details go to the server log
// (with a reference id); the user never sees stack traces, database error
// text, provider responses or configuration.

import { GeminiError } from "./gemini.ts";

export interface SafeError { status: number; error: string; kind: string }

export function toSafeError(e: unknown, referenceId: string): SafeError {
  if (e instanceof GeminiError) {
    if (e.kind === "timeout") return { status: 504, kind: "model_timeout", error: "The AI service took too long to respond. Please try again." };
    if (e.kind === "rate_limited" || e.kind === "unavailable") return { status: 503, kind: "model_unavailable", error: "The AI service is busy right now. Please try again shortly." };
    return { status: 502, kind: "model_error", error: "The AI service could not complete the request." };
  }
  const message = e instanceof Error ? e.message : "";
  if (/Database function .* failed/.test(message)) return { status: 502, kind: "database_error", error: `The audit data could not be read right now. Reference: ${referenceId}` };
  return { status: 500, kind: "internal_error", error: `Something went wrong. Reference: ${referenceId}` };
}
