/**
 * Typed webhook events and the `isEvent` guard (`2027-02-01`).
 *
 * Kept apart from `webhooks.ts` (which verifies signatures) so the browser
 * entry can export `isEvent` and the event types without the signature code.
 */

import { hasValidFindings } from "./verdicts.js";
import type {
  CheckResult,
  CheckWebhookPayload,
  Coverage,
  ReviewContinuation,
  ReviewContinuationWebhookPayload,
  ReviewFull,
} from "./types.js";

// ── Typed events ─────────────────────────────────────────────────────────

export type WebhookEventKind =
  | "certificate.timestamped"
  | "certificate.withdrawn"
  | "review.completed"
  | "review.failed"
  | "review.cancelled"
  | "review.continuation.completed"
  | "review.continuation.failed"
  | "review.continuation.cancelled"
  | "check.completed"
  | "check.failed"
  | "check.cancelled"
  // Preserves autocomplete hints while tolerating future event kinds.
  | (string & NonNullable<unknown>);

export interface WebhookEventBase {
  event: WebhookEventKind;
  /** Stable delivery id (`event_id`): identical across retries of one event, so dedupe on it. */
  eventId: string;
  attempt: number;
  deliveredAt: string;
  status: string;
  /** The raw JSON payload as delivered. */
  raw: Record<string, unknown>;
}

/**
 * `event=certificate.timestamped` — the qualified timestamp landed and cover is in force.
 * Publish on this event when warranty cover is required.
 */
export interface CertificateTimestamped extends WebhookEventBase {
  event: "certificate.timestamped";
  coverage: Coverage;
  certificateId?: string | null;
  checkId?: string | null;
  reviewId?: string | null;
}

/**
 * `event=certificate.withdrawn` — a warranted verdict was withdrawn.
 * Cover ends for subsequent publication behind this certificate.
 */
export interface CertificateWithdrawn extends WebhookEventBase {
  event: "certificate.withdrawn";
  coverage: Coverage;
  certificateId?: string | null;
  checkId?: string | null;
  reviewId?: string | null;
}

/**
 * `event=review.completed` / `review.failed` / `review.cancelled` — a review ended.
 * Dedupe on `eventId`.
 */
export interface ReviewEventBase extends WebhookEventBase {
  event: "review.completed" | "review.failed" | "review.cancelled";
  reviewId: string;
  review: ReviewFull;
}

export interface ReviewCompleted extends ReviewEventBase {
  event: "review.completed";
}

export interface ReviewFailed extends ReviewEventBase {
  event: "review.failed";
}

export interface ReviewCancelled extends ReviewEventBase {
  event: "review.cancelled";
}

/** Any review event. */
export type ReviewEvent = ReviewCompleted | ReviewFailed | ReviewCancelled;

/**
 * `event=review.continuation.completed` / `review.continuation.failed` /
 * `review.continuation.cancelled` — a continuation of a review ended.
 */
export interface ReviewContinuationEventBase extends WebhookEventBase {
  event:
    | "review.continuation.completed"
    | "review.continuation.failed"
    | "review.continuation.cancelled";
  reviewId: string;
  runId: string;
  continuation: ReviewContinuation;
  review: ReviewFull;
  raw: ReviewContinuationWebhookPayload & Record<string, unknown>;
}

export interface ReviewContinuationCompleted extends ReviewContinuationEventBase {
  event: "review.continuation.completed";
}

export interface ReviewContinuationFailed extends ReviewContinuationEventBase {
  event: "review.continuation.failed";
}

export interface ReviewContinuationCancelled extends ReviewContinuationEventBase {
  event: "review.continuation.cancelled";
}

/** Any review continuation event. */
export type ReviewContinuationEvent =
  | ReviewContinuationCompleted
  | ReviewContinuationFailed
  | ReviewContinuationCancelled;

/**
 * `event=check.completed` / `check.failed` / `check.cancelled` — a `/check` run ended.
 * Dedupe on `eventId`.
 */
export interface CheckEventBase extends WebhookEventBase {
  event: "check.completed" | "check.failed" | "check.cancelled";
  checkId: string;
  check: CheckResult;
  raw: CheckWebhookPayload & Record<string, unknown>;
}

export interface CheckCompleted extends CheckEventBase {
  event: "check.completed";
}

export interface CheckFailed extends CheckEventBase {
  event: "check.failed";
}

export interface CheckCancelled extends CheckEventBase {
  event: "check.cancelled";
}

/** Any `/check` event. */
export type CheckEvent = CheckCompleted | CheckFailed | CheckCancelled;

/** Every event `parse` returns, discriminated on `event`. */
export type WebhookEvent =
  | ReviewCompleted
  | ReviewFailed
  | ReviewCancelled
  | ReviewContinuationCompleted
  | ReviewContinuationFailed
  | ReviewContinuationCancelled
  | CheckCompleted
  | CheckFailed
  | CheckCancelled
  | CertificateTimestamped
  | CertificateWithdrawn
  | WebhookEventBase; // catch-all for forward compatibility

export function has(o: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}

export function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Each known event kind, as {@link isEvent} narrows it. */
export interface WebhookEventMap {
  "certificate.timestamped": CertificateTimestamped;
  "certificate.withdrawn": CertificateWithdrawn;
  "review.completed": ReviewCompleted;
  "review.failed": ReviewFailed;
  "review.cancelled": ReviewCancelled;
  "review.continuation.completed": ReviewContinuationCompleted;
  "review.continuation.failed": ReviewContinuationFailed;
  "review.continuation.cancelled": ReviewContinuationCancelled;
  "check.completed": CheckCompleted;
  "check.failed": CheckFailed;
  "check.cancelled": CheckCancelled;
}

function nestedStatus(v: unknown): unknown {
  return asObject(v)?.["status"];
}

function isReviewShape(v: unknown): boolean {
  const r = asObject(v);
  return (
    !!r &&
    typeof r["review_id"] === "string" &&
    typeof r["status"] === "string" &&
    hasValidFindings(r["findings"]) &&
    asObject(r["credits"]) !== null
  );
}

function isReviewContinuationShape(v: unknown): boolean {
  const c = asObject(v);
  return (
    !!c &&
    typeof c["run_id"] === "string" &&
    c["run_id"] !== "" &&
    typeof c["status"] === "string" &&
    asObject(c["progress"]) !== null &&
    asObject(c["credits"]) !== null
  );
}

function isCheckShape(v: unknown): boolean {
  const c = asObject(v);
  return (
    !!c &&
    typeof c["check_id"] === "string" &&
    typeof c["status"] === "string" &&
    hasValidFindings(c["findings"]) &&
    asObject(c["credits"]) !== null
  );
}

/**
 * Narrow a parsed event to one kind without a cast:
 *
 * ```ts
 * const event = await hooks.unwrap(request);
 * if (isEvent(event, "review.completed")) {
 *   console.log(event.review.result, event.review.findings.length);
 * }
 * ```
 *
 * True only when the event's name is `kind` AND the required members were
 * present and valid. Needs no crypto, so the browser entry exports it too.
 */
export function isEvent<K extends keyof WebhookEventMap>(
  event: WebhookEvent,
  kind: K,
): event is WebhookEventMap[K] {
  if (!event || event.event !== kind) return false;
  const e = event as unknown as Record<string, unknown>;
  const raw = asObject(e["raw"]) ?? {};
  if (kind === "certificate.timestamped" || kind === "certificate.withdrawn") {
    return asObject(raw["coverage"]) !== null;
  }
  if (kind.startsWith("review.continuation.")) {
    const expected = kind.slice("review.continuation.".length);
    const review = asObject(e["review"]);
    const continuation = asObject(e["continuation"]);
    const rawStatus = raw["status"];
    return (
      typeof e["eventId"] === "string" &&
      e["eventId"] !== "" &&
      typeof e["reviewId"] === "string" &&
      e["reviewId"] !== "" &&
      typeof e["runId"] === "string" &&
      e["runId"] !== "" &&
      isReviewShape(review) &&
      review?.["review_id"] === e["reviewId"] &&
      isReviewContinuationShape(continuation) &&
      continuation?.["run_id"] === e["runId"] &&
      continuation?.["status"] === expected &&
      (rawStatus === undefined || rawStatus === expected)
    );
  }
  if (kind.startsWith("review.")) {
    return isReviewShape(e["review"]) && nestedStatus(e["review"]) === kind.slice("review.".length);
  }
  if (kind.startsWith("check.")) {
    return isCheckShape(e["check"]) && nestedStatus(e["check"]) === kind.slice("check.".length);
  }
  return false;
}
