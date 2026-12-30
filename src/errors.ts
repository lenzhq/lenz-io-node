/**
 * Typed exception hierarchy for the Lenz SDK (`2027-02-01`).
 *
 * All HTTP error responses funnel through `mapResponseToError`, which is
 * table-driven: one place to update when the API adds new error contracts.
 *
 * Every error subclass carries a `requestId` (the `X-Request-ID` value from
 * the response headers) so customers can quote it on support tickets.
 *
 * Error messages follow the Rust-style format:
 *
 *     Cause:  {what went wrong}
 *     Fix:    {what to do about it}
 *     Docs:   https://lenz.io/docs/{topic}
 *     Request ID: {id}
 */

import type { CheckResult, Failure, ReviewFull } from "./types.js";

const DOCS_BASE = "https://lenz.io/docs";
const CANCELLED_DOCS_URL = `${DOCS_BASE}/errors#cancelled`;

export interface LenzErrorContext {
  message?: string;
  cause?: string;
  fix?: string;
  docUrl?: string;
  requestId?: string;
  statusCode?: number;
  /** The server's machine-readable error code, e.g. `"no_credits"`. */
  code?: string;
  body?: Record<string, unknown> | null;
  /**
   * Whether the same request can succeed later. Omitted: derived from
   * `statusCode` and `body` (see {@link LenzError.retryable}).
   */
  retryable?: boolean | null;
}

/**
 * The 409 codes that mean "the same request, sent again later, can succeed":
 * the first request with this `Idempotency-Key` is still in flight
 * (`idempotency_conflict`) or the resource is not ready yet (`not_ready`).
 */
const RETRYABLE_409_CODES: readonly string[] = ["idempotency_conflict", "not_ready"];

/** The boolean `retryable` a body states: its `failure` block's first, else its own. */
function statedRetryable(body: Record<string, unknown> | null | undefined): boolean | null {
  const failure = body?.["failure"];
  if (failure && typeof failure === "object" && !Array.isArray(failure)) {
    const stated = (failure as Record<string, unknown>)["retryable"];
    if (typeof stated === "boolean") return stated;
  }
  const stated = body?.["retryable"];
  return typeof stated === "boolean" ? stated : null;
}

/**
 * A 5xx body for work that failed on our side (`code` `internal`). The generic
 * 500 (`internal_error`) is another code and stays retryable.
 */
function isInternalFailure(
  statusCode: number,
  body: Record<string, unknown> | null | undefined,
): boolean {
  return statusCode >= 500 && statusCode < 600 && body?.["code"] === "internal";
}

/**
 * Whether a 5xx answer says that sending the same request again cannot
 * succeed: a body stating `retryable: false` (top level or in its `failure`
 * block), or the code `internal`.
 */
export function failureWillNotSucceedAgain(statusCode: number, body: unknown): boolean {
  if (statusCode < 500 || statusCode >= 600) return false;
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  const stated = statedRetryable(b);
  return stated !== null ? !stated : isInternalFailure(statusCode, b);
}

/**
 * `retryable` for an error built from a status and a body: a boolean the body
 * states wins; else 429, 5xx and retryable 409s are retryable, any other 4xx
 * is not, and no status is unknown.
 */
function deriveRetryable(
  statusCode: number,
  body: Record<string, unknown> | null | undefined,
  code: string,
): boolean | null {
  const stated = statedRetryable(body);
  if (stated !== null) return stated;
  if (isInternalFailure(statusCode, body)) return false;
  if (statusCode === 429 || (statusCode >= 500 && statusCode < 600)) return true;
  if (statusCode === 409 && RETRYABLE_409_CODES.includes(code)) return true;
  if (statusCode >= 400 && statusCode < 500) return false;
  return null;
}

export class LenzError extends Error {
  cause_: string;
  fix: string;
  docUrl: string;
  requestId: string;
  statusCode: number;
  /** The server's machine-readable error code, e.g. `"no_credits"`; `""` when absent. */
  code: string;
  /** The parsed JSON body of the error response, exactly as sent. */
  body: Record<string, unknown> | null;
  /** Whether sending the same request again later can succeed, or `null` when unknown. */
  retryable?: boolean | null;
  /** The `Idempotency-Key` sent on the call, when it sent one. */
  idempotencyKey?: string;
  /** The `X-Lenz-API-Version` named by the error response, or `""` when absent. */
  servedVersion?: string;
  /** Lowercased response headers, or `undefined` when no HTTP answer was received. */
  headers?: Record<string, string>;

  constructor(ctx: LenzErrorContext = {}, options?: { cause?: unknown }) {
    super(ctx.message || new.target.name, options);
    this.name = new.target.name;
    this.cause_ = ctx.cause ?? "";
    this.fix = ctx.fix ?? "";
    this.docUrl = ctx.docUrl ?? "";
    this.requestId = ctx.requestId ?? "";
    this.statusCode = ctx.statusCode ?? 0;
    this.code = ctx.code ?? "";
    this.body = ctx.body ?? null;
    this.servedVersion = "";
    this.retryable =
      ctx.retryable !== undefined
        ? ctx.retryable
        : deriveRetryable(this.statusCode, this.body, this.code);
  }

  override toString(): string {
    const lines: string[] = [this.message || this.name];
    if (this.cause_) lines.push(`  Cause:  ${this.cause_}`);
    if (this.fix) lines.push(`  Fix:    ${this.fix}`);
    if (this.docUrl) lines.push(`  Docs:   ${this.docUrl}`);
    if (this.requestId) lines.push(`  Request ID: ${this.requestId}`);
    return lines.join("\n");
  }
}

/** 401 / 403 — the credential is missing, invalid, expired, or revoked. */
export class LenzAuthError extends LenzError {}

/**
 * The configured `apiKey` contains a character that cannot ride an
 * `Authorization` header (space, control char, or non-ASCII), refused before
 * any request (`statusCode` 0). Subclasses {@link LenzAuthError}.
 */
export class LenzInvalidKeyError extends LenzAuthError {}

/**
 * No API key is configured and the call requires authentication. Thrown before
 * any request (`statusCode` 0). Subclasses {@link LenzAuthError}.
 */
export class LenzMissingKeyError extends LenzAuthError {}

/**
 * 402 — out of check balance, or your plan does not cover this call.
 *
 * `remaining` and `requested` are in the capability's own unit; `creditBalance`
 * and `cost` report the same rejection in pool checks (`credits_remaining`, `cost`).
 */
export class LenzQuotaExceededError extends LenzError {
  /** Where the wall lifts — the plans page. */
  upgradeUrl = "";
  /** Usable capacity left for the capability, or `null` if unreported. */
  remaining: number | null = null;
  /** ISO-8601 timestamp of the next monthly reset, or `null`. */
  resetsAt: string | null = null;
  /** How many units were asked for, or `null`. */
  requested: number | null = null;
  /** Checks left in the account's balance (`credits_remaining`), or `null`. */
  creditBalance: number | null = null;
  /** Checks the rejected call would have taken (`cost`), or `null`. */
  cost: number | null = null;
}

/**
 * Local `code`s on a {@link LenzValidationError} raised before any request
 * (`statusCode` 0) for an unusable argument.
 */
export const USAGE_ERROR_CODES = [
  "blank_input",
  "empty_list",
  "invalid_page_size",
  "invalid_page",
  "invalid_id",
  "invalid_header",
  "invalid_option",
  "conflicting_input",
  "invalid_argument",
] as const;

/** One of {@link USAGE_ERROR_CODES}. */
export type UsageErrorCode = (typeof USAGE_ERROR_CODES)[number];

export class LenzValidationError extends LenzError {
  errors: Array<Record<string, unknown>> = [];
  /** Argument name on a local validation error (`statusCode` 0). */
  declare param?: string;
}

/** 429 — rate limited. */
export class LenzRateLimitError extends LenzError {
  /** Seconds until the next allowed call, from the header or the body. */
  retryAfter = 0;
  /** The cap that was hit, when stated. */
  limit: number | null = null;
  /** Where the cap lifts, when stated. */
  upgradeUrl = "";
}

export class LenzAPIError extends LenzError {
  /** Seconds a 5xx's `Retry-After` (or body `retry_after`) asked to wait, or `null`. */
  retryAfter: number | null = null;
}

/** 503 with `code` `"upstream_unavailable"` or `"capacity"`. Subclasses {@link LenzAPIError}. */
export class LenzUpstreamUnavailableError extends LenzAPIError {}

/** A 2xx/3xx whose body or shape is not a valid Lenz answer. Subclasses {@link LenzAPIError}. */
export class LenzInvalidResponseError extends LenzAPIError {
  /** First 1,000 characters of the received body (then `…`). */
  bodyText = "";
}

/** The request never received an HTTP answer (DNS, refused/dropped connection, TLS). */
export class LenzConnectionError extends LenzAPIError {
  constructor(ctx: LenzErrorContext = {}, options?: { cause?: unknown }) {
    super({ retryable: true, ...ctx }, options);
  }
}

/** One HTTP attempt exceeded `timeoutMs`. Subclasses {@link LenzConnectionError}. */
export class LenzRequestTimeoutError extends LenzConnectionError {}

/** 404 — nothing with that id is visible to this credential. */
export class LenzNotFoundError extends LenzError {}

/** Base class for wait timeouts (`ReviewTimeoutError`, `CheckTimeoutError`). */
export class LenzTimeoutError extends LenzError {}

/** Base class for terminal run failures (`ReviewFailedError`, `CheckFailedError`). */
export class LenzPipelineError extends LenzError {
  failureReason = "";
  failureClass = "";
  override retryable: boolean | null = null;
  hint = "";
}

/** 410 — the resource was removed under its account's retention period or its content expired. */
export class LenzGoneError extends LenzError {
  /** ISO-8601 timestamp of the removal, or `null` when absent. */
  purgedAt: string | null = null;
}

export class LenzWebhookSignatureError extends LenzError {}

/**
 * The API answered a successful call in an `X-Lenz-API-Version` other than
 * `"2027-02-01"`. The body is returned unparsed on `body`.
 */
export class LenzApiVersionError extends LenzError {
  /** The version the response named. Same as `servedVersion`. */
  apiVersion = "";
  /** The version this SDK reads (`API_VERSION`, `"2027-02-01"`). */
  expectedVersion = "";
  override retryable: boolean | null = false;
}

/**
 * The caller's `signal` fired. Not a {@link LenzError}; `name` is `"AbortError"`
 * and `cause` is the signal's `reason`.
 */
export class LenzAbortError extends Error {
  /** The request's `Idempotency-Key`, when sent. */
  idempotencyKey?: string;
  /** The review the call was waiting on. */
  reviewId?: string;
  /** The review continuation run the call was waiting on. */
  runId?: string;
  /** The check the call was waiting on. */
  checkId?: string;

  constructor(message = "The call was aborted.", options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AbortError";
  }
}

/**
 * `reviewAndWait`, `reviewFileAndWait`, `waitForReview`, or
 * `continueReviewAndWait` reached its deadline before finishing.
 */
export class ReviewTimeoutError extends LenzTimeoutError {
  reviewId: string;
  /** Continuation run identifier when thrown by `continueReviewAndWait`. */
  runId?: string;
  partial: ReviewFull | null;

  constructor(reviewId: string, partial: ReviewFull | null, timeoutMs: number, runId?: string) {
    super(
      runId
        ? {
            message: `Review continuation ${runId} on ${reviewId} did not finish within ${timeoutMs}ms`,
            cause: "The continuation is still running server-side.",
            fix: `Read it later with client.getReview('${reviewId}', { runId: '${runId}' }), or wait on the review.continuation.completed webhook.`,
            docUrl: `${DOCS_BASE}/quickstart`,
          }
        : {
            message: `Review ${reviewId} did not finish within ${timeoutMs}ms`,
            cause: "The review is still running server-side.",
            fix: `Read it later with client.getReview('${reviewId}'), or wait on the review.completed webhook.`,
            docUrl: `${DOCS_BASE}/quickstart`,
          },
    );
    this.reviewId = reviewId;
    if (runId !== undefined) this.runId = runId;
    this.partial = partial;
  }
}

/** `checkAndWait` reached its deadline before the check ended; it keeps running. */
export class CheckTimeoutError extends LenzTimeoutError {
  checkId: string;
  partial: CheckResult | null;

  constructor(checkId: string, partial: CheckResult | null, timeoutMs: number) {
    super({
      message: `Check ${checkId} did not finish within ${timeoutMs}ms`,
      cause: "The check is still running server-side.",
      fix: `Read it later with client.getCheck('${checkId}'), or wait on the check.completed webhook.`,
      docUrl: `${DOCS_BASE}/quickstart`,
    });
    this.checkId = checkId;
    this.partial = partial;
  }
}

const CANCELLED_FAILURE: Failure = {
  code: "cancelled",
  detail: "Cancelled.",
  failure_class: "cancelled",
  retryable: false,
  hint: null,
  docs_url: CANCELLED_DOCS_URL,
};

/** `reviewAndWait` / `reviewFileAndWait` / `waitForReview` read a review that ended `failed` or `cancelled`. */
export class ReviewFailedError extends LenzPipelineError {
  reviewId: string;
  review: ReviewFull;

  constructor(review: ReviewFull) {
    const failure =
      review.failure ?? (review.status === "cancelled" ? CANCELLED_FAILURE : undefined);
    const code = failure?.code ?? "";
    const hint = failure?.hint ?? "";
    super({
      message: `Review ${review.review_id} failed: ${code || "unknown"}`,
      cause: failure?.detail || code || "unknown",
      fix:
        hint ||
        (!failure
          ? `The review failed without a stated reason; read it with client.getReview('${review.review_id}').`
          : failure.retryable
            ? "Transient provider outage — resubmit the same draft after a short wait."
            : "Resubmit with a different draft."),
      docUrl: failure?.docs_url || `${DOCS_BASE}/errors`,
      code,
    });
    this.reviewId = review.review_id;
    this.review = review;
    this.failureReason = code;
    this.failureClass = failure?.failure_class ?? "";
    this.retryable = typeof failure?.retryable === "boolean" ? failure.retryable : null;
    this.hint = hint;
  }
}

/** `checkAndWait` read a check that ended `failed` or `cancelled`. */
export class CheckFailedError extends LenzPipelineError {
  checkId: string;
  check: CheckResult;

  constructor(check: CheckResult) {
    const failure = check.failure ?? (check.status === "cancelled" ? CANCELLED_FAILURE : undefined);
    const code = failure?.code ?? "";
    const hint = failure?.hint ?? "";
    super({
      message: `Check ${check.check_id} failed: ${code || "unknown"}`,
      cause: failure?.detail || code || "unknown",
      fix:
        hint ||
        (!failure
          ? `The check failed without a stated reason; read it with client.getCheck('${check.check_id}').`
          : failure.retryable
            ? "Retry the same request after a short wait."
            : "Check the request and resubmit."),
      docUrl: failure?.docs_url || `${DOCS_BASE}/errors`,
      code,
    });
    this.checkId = check.check_id;
    this.check = check;
    this.failureReason = code;
    this.failureClass = failure?.failure_class ?? "";
    this.retryable = typeof failure?.retryable === "boolean" ? failure.retryable : null;
    this.hint = hint;
  }
}

// ── Mapping table ────────────────────────────────────────────────────────

interface StatusEntry {
  cls: new (ctx: LenzErrorContext) => LenzError;
  message: string;
  docUrl: string;
}

const STATUS_MAP: Record<number, StatusEntry> = {
  401: { cls: LenzAuthError, message: "Unauthorized", docUrl: `${DOCS_BASE}/auth` },
  403: { cls: LenzAuthError, message: "Forbidden", docUrl: `${DOCS_BASE}/auth` },
  402: {
    cls: LenzQuotaExceededError,
    message: "Payment required",
    docUrl: `${DOCS_BASE}/billing`,
  },
  422: {
    cls: LenzValidationError,
    message: "Validation failed",
    docUrl: `${DOCS_BASE}/errors/validation`,
  },
  429: {
    cls: LenzRateLimitError,
    message: "Rate limit exceeded",
    docUrl: `${DOCS_BASE}/rate-limits`,
  },
  404: { cls: LenzNotFoundError, message: "HTTP 404", docUrl: `${DOCS_BASE}/errors` },
};

const GONE_410: StatusEntry = {
  cls: LenzGoneError,
  message: "Resource removed",
  docUrl: `${DOCS_BASE}/errors`,
};
const GONE_FIX =
  "Its account's retention period removed it. A certificate issued for it is still available.";
const CONTENT_EXPIRED_FIX =
  "The original review content has expired and can no longer be continued. Submit a new review instead.";

const FIX_HINTS: Record<number, string> = {
  401: "Your credential is missing, invalid or expired. Check the key you passed, or get a new one at https://lenz.io/api-credentials.",
  403: "This key doesn't have access to that resource.",
  402: "Top up or upgrade at https://lenz.io/plans, or wait for the period reset.",
  422: "Check the request body against the OpenAPI spec.",
  429: "Wait Retry-After seconds and retry.",
  404: "Check the id or key the call names: nothing with it is visible to this credential. Retrying will not help.",
};

/** Longest `Retry-After` slept through inside the automatic retry ladder. */
export const MAX_RETRY_AFTER_SLEEP = 60;

/** 503 body `code` values that map to {@link LenzUpstreamUnavailableError}. */
export const UPSTREAM_503_CODES: readonly string[] = ["upstream_unavailable", "capacity"];

function optNumber(value: unknown): number | null {
  if (typeof value === "string") value = value.trim();
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function optString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function parseBody(raw: string | undefined | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function getHeader(headers: Record<string, string>, name: string): string {
  return headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()] ?? "";
}

/** Longest wait `retryAfter` reports, in seconds (fits `setTimeout` in ms). */
const MAX_STATED_WAIT_S = 2_147_483;

function capWait(seconds: number | null): number | null {
  return seconds === null ? null : Math.min(seconds, MAX_STATED_WAIT_S);
}

/** Build the typed {@link LenzError} subclass for an HTTP error response. */
export function mapResponseToError(
  statusCode: number,
  body: string | null | undefined,
  headers: Record<string, string> = {},
): LenzError {
  const parsed = parseBody(body);
  const requestId = getHeader(headers, "X-Request-ID");
  const code = typeof parsed["code"] === "string" ? (parsed["code"] as string) : "";

  let entry: StatusEntry;
  if (statusCode in STATUS_MAP) {
    entry = STATUS_MAP[statusCode]!;
  } else if (
    statusCode === 410 &&
    (code === "purged" ||
      code === "gone" ||
      code === "review_expired" ||
      code === "content_expired")
  ) {
    entry = GONE_410;
  } else if (statusCode === 503 && UPSTREAM_503_CODES.includes(code)) {
    entry = {
      cls: LenzUpstreamUnavailableError,
      message: "Service temporarily unavailable",
      docUrl: `${DOCS_BASE}/errors#unavailable`,
    };
  } else if (statusCode >= 500 && statusCode < 600) {
    entry = { cls: LenzAPIError, message: "Server error", docUrl: `${DOCS_BASE}/errors` };
  } else {
    entry = { cls: LenzError, message: `HTTP ${statusCode}`, docUrl: `${DOCS_BASE}/errors` };
  }

  const detailRaw = parsed["detail"];
  const detail =
    typeof detailRaw === "string"
      ? detailRaw
      : Array.isArray(detailRaw)
        ? "Validation failed"
        : entry.message;

  const docUrl = optString(parsed["docs_url"]) || entry.docUrl;

  const err = new entry.cls({
    message: detail,
    cause: detail,
    fix:
      FIX_HINTS[statusCode] ?? "Retry; if the error persists, file an issue with the Request ID.",
    docUrl,
    requestId,
    statusCode,
    code,
    body: parsed,
  });
  err.headers = Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  err.servedVersion = (err.headers["x-lenz-api-version"] ?? "").trim();

  if (err instanceof LenzGoneError) {
    err.fix =
      optString(parsed["hint"]) || (code === "content_expired" ? CONTENT_EXPIRED_FIX : GONE_FIX);
    const purgedAt = parsed["purged_at"];
    err.purgedAt = typeof purgedAt === "string" && purgedAt ? purgedAt : null;
  } else if (err instanceof LenzAPIError) {
    err.retryAfter = capWait(
      optNumber(parsed["retry_after"]) ?? optNumber(getHeader(headers, "Retry-After")),
    );
  } else if (err instanceof LenzQuotaExceededError) {
    err.upgradeUrl = optString(parsed["upgrade_url"]);
    err.remaining = optNumber(parsed["remaining"]);
    err.requested = optNumber(parsed["requested"]);
    err.creditBalance = optNumber(parsed["credits_remaining"]);
    err.cost = optNumber(parsed["cost"]);
    if (err.remaining === null) {
      const unit =
        err.cost !== null && err.requested ? err.cost / err.requested : (err.cost ?? null);
      if (err.creditBalance !== null && unit) {
        err.remaining = Math.floor(err.creditBalance / unit);
      }
    }
    const resetsAt = parsed["resets_at"];
    err.resetsAt = typeof resetsAt === "string" && resetsAt ? resetsAt : null;
  } else if (err instanceof LenzValidationError) {
    if (Array.isArray(parsed["errors"])) {
      err.errors = parsed["errors"] as Array<Record<string, unknown>>;
    } else if (Array.isArray(parsed["detail"])) {
      err.errors = parsed["detail"] as Array<Record<string, unknown>>;
    }
  } else if (err instanceof LenzRateLimitError) {
    err.limit = optNumber(parsed["limit"]);
    err.upgradeUrl = optString(parsed["upgrade_url"]);
    err.retryAfter =
      capWait(optNumber(getHeader(headers, "Retry-After")) ?? optNumber(parsed["retry_after"])) ??
      0;
  }

  if (statusCode === 422 && code === "page_unreadable") {
    err.fix = optString(parsed["hint"]) || "Paste the page's text instead.";
  } else if (statusCode >= 500 && statusCode < 600 && err.retryable === false) {
    err.fix =
      optString(parsed["hint"]) ||
      "This failed on our side and sending the same request again will not help. " +
        "If it keeps happening, contact support (https://lenz.io/contact) with the request id.";
  }

  return err;
}
