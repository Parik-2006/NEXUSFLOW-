/**
 * Client AI request helper (Phase 4, Tasks 4 / 9).
 * • bounded client deadline (slightly above the server's 25 s AI deadline)
 * • user cancellation via AbortController
 * • idempotency key reused on retry (server de-duplicates the message)
 * • truthful, human-readable statuses — a timeout or outage is never shown
 *   as an AI-generated answer
 */
export type AiClientStatus = "ok" | "timeout" | "canceled" | "network" | "http_error";

export const CLIENT_AI_DEADLINE_MS = 32_000;

export function newClientRequestId(): string {
  const rnd = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `cr-${rnd}`.slice(0, 64);
}

export async function aiFetch(
  url: string,
  { token, body, signal, timeoutMs = CLIENT_AI_DEADLINE_MS, fetchImpl = fetch }: { token: string; body: unknown; signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<{ status: AiClientStatus; httpStatus?: number; data?: unknown }> {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const onAbort = () => ctl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { status: "http_error", httpStatus: res.status, data };
    return { status: "ok", httpStatus: res.status, data };
  } catch {
    if (timedOut) return { status: "timeout" };
    if (signal?.aborted) return { status: "canceled" };
    return { status: "network" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const optStr = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/** Server error text from an error body, if it is a string. */
export function errorFromBody(data: unknown): string | undefined {
  return isObj(data) ? optStr(data.error) : undefined;
}

export interface AdvisorAssistantMessage {
  _id?: string;
  /** Only meaningful when status is "ok"; otherwise the UI shows a truthful notice. */
  content: string;
  provider?: string;
  model: string | null;
  status: string;
  feedback?: AdvisorFeedback;
}
export interface AdvisorFeedback { rating?: "helpful" | "unhelpful" | null; comment?: string }
export interface AdvisorChatResponse {
  conversationId?: string;
  deduplicated: boolean;
  assistantMessage: AdvisorAssistantMessage | null;
}

function parseFeedback(v: unknown): AdvisorFeedback | undefined {
  if (!isObj(v)) return undefined;
  const rating = v.rating === "helpful" || v.rating === "unhelpful" ? v.rating : null;
  return { rating, comment: optStr(v.comment) };
}

/**
 * Validates POST /api/projects/:id/ai/chat. Anything that is not the expected
 * shape becomes status "invalid_output" — never shown as an AI answer.
 */
export function parseAdvisorChatResponse(data: unknown): AdvisorChatResponse {
  if (!isObj(data)) return { deduplicated: false, assistantMessage: { content: "", model: null, status: "invalid_output" } };
  const m = data.assistantMessage;
  let assistantMessage: AdvisorAssistantMessage | null = null;
  if (isObj(m)) {
    const provider = optStr(m.provider);
    const declared = optStr(m.status);
    let status = declared || (provider && provider !== "none" ? "ok" : "unavailable");
    if (status === "ok" && typeof m.content !== "string") status = "invalid_output";
    assistantMessage = {
      _id: optStr(m._id),
      content: typeof m.content === "string" ? m.content : "",
      provider,
      model: optStr(m.model) ?? null,
      status,
      feedback: parseFeedback(m.feedback),
    };
  } else if (m !== undefined && m !== null) {
    assistantMessage = { content: "", model: null, status: "invalid_output" };
  }
  return { conversationId: optStr(data.conversationId), deduplicated: data.deduplicated === true, assistantMessage };
}

/** Human-readable text for a client status or a server AI status. */
export function describeAiStatus(status: string, retryAfterMs?: number | null): string {
  const wait = retryAfterMs && retryAfterMs > 0 ? ` Try again in about ${Math.ceil(retryAfterMs / 1000)} s.` : " Please try again shortly.";
  switch (status) {
    case "timeout": case "deadline": return "The AI request took too long and was stopped. No answer was generated.";
    case "canceled": return "Request canceled.";
    case "network": return "Unable to reach the NEXUSFLOW server. Check your connection and retry.";
    case "rate_limited": return `AI request limit reached.${wait}`;
    case "quota_exhausted": return `The free AI provider quota is currently exhausted.${wait}`;
    case "unavailable": return "AI is temporarily unavailable. Project management features keep working.";
    case "policy_rejected": return "This AI request is not permitted under the zero-cost policy.";
    case "invalid_output": return "The AI response was invalid and was discarded.";
    default: return "The AI request failed. Please retry.";
  }
}
