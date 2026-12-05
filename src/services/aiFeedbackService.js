import { supabase } from "../lib/supabase";
import { buildFeedbackRow } from "../utils/aiFeedback";

/** Saves (or changes) the user's rating of one answer. */
export async function saveFeedback(input) {
    const row = buildFeedbackRow(input);
    if (!row) return;
    const { error } = await supabase.from("ai_feedback").upsert(row, { onConflict: "user_id,message_key" });
    if (error) throw error;
}

/** Withdraws a rating. */
export async function clearFeedback(userId, key) {
    if (!userId || !key) return;
    const { error } = await supabase.from("ai_feedback").delete().eq("user_id", userId).eq("message_key", key);
    if (error) throw error;
}

/** Summary for supervisors/admins; the database decides what the caller may count. */
export async function getFeedbackSummary(startDate = null, endDate = null) {
    const { data, error } = await supabase.rpc("ai_feedback_summary", { p_start_date: startDate, p_end_date: endDate });
    if (error) throw error;
    return data;
}
