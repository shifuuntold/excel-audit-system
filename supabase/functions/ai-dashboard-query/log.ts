// Safe structured logging for the AI endpoint.
// One JSON line per event. Anything that looks like a credential is
// removed before printing, and raw audit data / questions are never passed
// in (callers log sizes and categories, not content).

const SENSITIVE_KEY = /key|token|authorization|secret|password|jwt|cookie/i;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth limit]";
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1)]),
    );
  }
  if (typeof value === "string") return value.length > 300 ? `${value.slice(0, 300)}...` : value;
  return value;
}

export type Level = "info" | "warn" | "error";

export function formatEvent(level: Level, event: string, fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ level, event, ts: new Date().toISOString(), ...(redact(fields) as Record<string, unknown>) });
}

export function logEvent(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = formatEvent(level, event, fields);
  if (level === "error") console.error(line); else if (level === "warn") console.warn(line); else console.log(line);
}
