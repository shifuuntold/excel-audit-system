/**
 * Feedback on AI answers: pure helpers (no network), so they can be tested.
 * Only metadata is recorded, never the question or answer text.
 */

export const FEEDBACK_REASONS = [
    { key: "wrong_numbers", label: "Wrong numbers" },
    { key: "missing_information", label: "Missing information" },
    { key: "unclear", label: "Unclear" },
    { key: "not_actionable", label: "Not actionable" },
    { key: "other", label: "Other" },
];

const REASON_KEYS = new Set(FEEDBACK_REASONS.map((r) => r.key));
const CONFIDENCE = new Set(["High", "Medium", "Low"]);

/** A key that stays unique for the message even if the screen's own ids restart. */
export function newFeedbackKey() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return `fb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Builds the database row for a rating, or null when there is nothing valid to save.
 * @param {{userId: string, key: string, feedback: "helpful"|"unhelpful", reason?: string|null, result?: object|null}} input
 */
export function buildFeedbackRow({ userId, key, feedback, reason = null, result = null }) {
    if (!userId || !key || (feedback !== "helpful" && feedback !== "unhelpful")) return null;
    const confidence = result?.confidence?.level;
    return {
        user_id: userId,
        message_key: key,
        mode: "query",
        query_type: typeof result?.queryType === "string" ? result.queryType : null,
        feedback,
        // a reason only applies to an unhelpful rating
        reason: feedback === "unhelpful" && REASON_KEYS.has(reason) ? reason : null,
        verification_status: typeof result?.verification?.status === "string" ? result.verification.status : null,
        data_confidence: CONFIDENCE.has(confidence) ? confidence : null,
    };
}

/** The next rating when a thumb is pressed: pressing the active one withdraws it. */
export function nextFeedback(current, pressed) {
    return current === pressed ? null : pressed;
}
