import { describe, it, expect } from "vitest";
import { FEEDBACK_REASONS, buildFeedbackRow, newFeedbackKey, nextFeedback } from "../aiFeedback";

const result = { queryType: "risk_summary", verification: { status: "verified" }, confidence: { level: "Medium" }, answer: "SECRET ANSWER TEXT" };

describe("feedback rows", () => {
    it("records metadata only: never the question or answer text", () => {
        const row = buildFeedbackRow({ userId: "u1", key: "key-12345678", feedback: "helpful", result });
        expect(row).toEqual({
            user_id: "u1", message_key: "key-12345678", mode: "query", query_type: "risk_summary",
            feedback: "helpful", reason: null, verification_status: "verified", data_confidence: "Medium",
        });
        expect(JSON.stringify(row)).not.toMatch(/SECRET/);
    });
    it("keeps a valid reason only for an unhelpful rating", () => {
        expect(buildFeedbackRow({ userId: "u", key: "key-12345678", feedback: "unhelpful", reason: "wrong_numbers", result }).reason).toBe("wrong_numbers");
        expect(buildFeedbackRow({ userId: "u", key: "key-12345678", feedback: "helpful", reason: "wrong_numbers", result }).reason).toBeNull();
        expect(buildFeedbackRow({ userId: "u", key: "key-12345678", feedback: "unhelpful", reason: "made_up", result }).reason).toBeNull();
    });
    it("tolerates a missing result and drops unexpected confidence values", () => {
        const row = buildFeedbackRow({ userId: "u", key: "key-12345678", feedback: "unhelpful" });
        expect(row).toMatchObject({ query_type: null, verification_status: null, data_confidence: null });
        expect(buildFeedbackRow({ userId: "u", key: "key-12345678", feedback: "helpful", result: { confidence: { level: "Very high" } } }).data_confidence).toBeNull();
    });
    it("returns nothing when the input is not valid", () => {
        expect(buildFeedbackRow({ userId: "", key: "k", feedback: "helpful" })).toBeNull();
        expect(buildFeedbackRow({ userId: "u", key: "", feedback: "helpful" })).toBeNull();
        expect(buildFeedbackRow({ userId: "u", key: "key-12345678", feedback: "great" })).toBeNull();
    });
    it("pressing the active rating withdraws it; pressing the other switches", () => {
        expect(nextFeedback(null, "helpful")).toBe("helpful");
        expect(nextFeedback("helpful", "helpful")).toBeNull();
        expect(nextFeedback("helpful", "unhelpful")).toBe("unhelpful");
    });
    it("message keys are unique and long enough for the table constraint", () => {
        const keys = new Set(Array.from({ length: 200 }, newFeedbackKey));
        expect(keys.size).toBe(200);
        for (const k of keys) expect(k.length).toBeGreaterThanOrEqual(8);
    });
    it("offers the same reasons the database accepts", () => {
        expect(FEEDBACK_REASONS.map((r) => r.key).sort()).toEqual(["missing_information", "not_actionable", "other", "unclear", "wrong_numbers"]);
    });
});
