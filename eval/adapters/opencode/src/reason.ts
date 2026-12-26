// Maps OpenCode failures onto Rigwell's TurnReason vocabulary.

export type TurnReason =
  | "completed"
  | "cancelled"
  | "permission_rejected"
  | "error"
  | "no_approver_available"
  | "prompt_rejected"
  | "model_authentication_failed"
  | "model_request_rejected"
  | "model_provider_unreachable"
  | "model_provider_unavailable"
  | "model_rate_limited"
  | "model_output_limit"
  | "structured_output_missing"
  | "structured_output_invalid"
  | "structured_output_schema_invalid"
  | "spec_handoff";

type StructuredError = {
  name?: string;
  type?: string;
  message?: string;
  status?: number;
  data?: { status?: number; message?: string; name?: string; isRetryable?: boolean; [key: string]: unknown };
};

export function reasonFromError(error: unknown): TurnReason {
  if (!error || typeof error !== "object") return "error";
  const value = error as StructuredError;
  const name = String(value.name ?? value.type ?? value.data?.name ?? "");
  const status = value.status ?? value.data?.status;
  const message = String(value.message ?? value.data?.message ?? "");
  if (/abort|cancel|interrupt/i.test(name) || /aborted|cancelled|canceled/i.test(message)) return "cancelled";
  if (/auth|unauthor|forbidden/i.test(name) || status === 401 || status === 403) return "model_authentication_failed";
  if (/context|overflow|length/i.test(name)) return "model_output_limit";
  if (status === 429 || /rate.?limit/i.test(name)) return "model_rate_limited";
  if (status === 404 || /not.?found|unreachable|econnrefused|enotfound/i.test(name + " " + message)) return "model_provider_unreachable";
  if (typeof status === "number" && status >= 500) return "model_provider_unavailable";
  if (typeof status === "number" && status >= 400) return "model_request_rejected";
  if (/prompt/i.test(name) && /reject/i.test(name)) return "prompt_rejected";
  return "error";
}

export function reasonFromFinish(finish: string | undefined, sawError: boolean): TurnReason {
  if (finish === "length") return "model_output_limit";
  if (finish === "error" || sawError) return "error";
  if (finish === "content-filter") return "prompt_rejected";
  return "completed";
}
