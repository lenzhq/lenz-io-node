/**
 * Public Lenz client — the ergonomic top-level surface.
 *
 * Multi-language SDK convention (39 languages):
 * - Request methods (`review`, `extract`, `check`, and legacy `verify` / `assess`)
 *   take `language?: string`. Omit the field (or pass empty string) for
 *   English (default) — the SDK then omits the key from the request
 *   body, preserving byte-identical wire format for existing English
 *   callers. Set `language: "es"` (or any of the 39 supported codes)
 *   to receive prose fields in that language. `review`, `reviewAndWait`,
 *   `extract`, `check`, `checkAndWait`, `assess`, `verify`, and `verifyAndWait`
 *   also take `language: "auto"`: the answer comes back in the language of the
 *   submitted text (for a review, one language for the whole draft; for `extract`,
 *   the statements are written in it). `verifyBatch` and `citecheck` do not take `"auto"`.
 * - Response shapes (`ReviewFull`, `CheckResult`, `ExtractedClaims`, `Verification`)
 *   expose `language` populated by the server. Verdict and
 *   status enums stay English regardless of language; only
 *   free-form prose follows the request.
 * - Mixing the two (e.g. `language: "en"` on a request) would send
 *   an extra `"language": "en"` key on every English call — breaks the
 *   byte-identical English path. The omit-when-empty convention exists
 *   precisely to avoid that.
 *
 * Three primary API surfaces: `review` checks a whole draft across six
 * verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) and returns
 * unified `findings[]` with `suggestion` (`rewrite` and `edits`); `extract`
 * (`statements[]`) and `check` (`findings[]`) are its composable parts for
 * custom pipelines. Legacy `assess`, `verify`, `verifyBatch`, and `citecheck`
 * remain supported for backward compatibility.
 *
 * ```ts
 * import { Lenz, isFlagged } from 'lenz-io';
 * const client = new Lenz(); // reads LENZ_API_KEY
 *
 * // 1. Review a whole draft (/review -> review.findings)
 * const review = await client.reviewAndWait({ text: draft, maxChecks: 30, suggestEdits: true });
 * for (const f of review.findings) {
 *   if (isFlagged(f)) console.log(f.verifier, f.triage, f.verdict, f.statement, f.suggestion?.rewrite);
 * }
 *
 * // 2. Extract checkable statements (/extract -> out.statements)
 * const out = await client.extract({ text: draft, locate: true });
 *
 * // 3. Run a verifier on up to 20 statements (/check -> check.findings)
 * const checked = await client.checkAndWait({
 *   verifier: 'fact',
 *   items: (out.statements ?? []).slice(0, 20),
 *   suggestEdits: true,
 * });
 * ```
 */

import {
  LenzAPIError,
  LenzAbortError,
  LenzApiVersionError,
  LenzAuthError,
  LenzConnectionError,
  LenzError,
  LenzGoneError,
  LenzInvalidKeyError,
  LenzMissingKeyError,
  LenzInvalidResponseError,
  LenzNeedsInputError,
  LenzNotFoundError,
  LenzPipelineError,
  LenzRequestTimeoutError,
  LenzTimeoutError,
  LenzValidationError,
  MAX_RETRY_AFTER_SLEEP,
  CitecheckFailedError,
  CitecheckTimeoutError,
  CheckFailedError,
  CheckTimeoutError,
  ReviewFailedError,
  ReviewTimeoutError,
  UPSTREAM_503_CODES,
  failureWillNotSucceedAgain,
  mapResponseToError,
  type UsageErrorCode,
} from "./errors.js";
import type {
  Result,
  AssessInput,
  AssessResponse,
  BatchAccepted,
  CancelResult,
  CancelReviewOptions,
  BatchItemResult,
  Certificate,
  CertificateListPage,
  ContinueReviewAndWaitOptions,
  ContinueReviewOptions,
  ExtractFileOptions,
  ExtractInput,
  ExtractedClaims,
  OnProgress,
  Progress,
  Citecheck,
  CitecheckAndWaitOptions,
  CitecheckInput,
  CitecheckStarted,
  CheckAndWaitOptions,
  CheckItemInput,
  CheckListPage,
  CheckOptions,
  CheckResult,
  ExportReviewOptions,
  FindingTriage,
  GetReviewOptions,
  GetStatusOptions,
  ListCertificatesInput,
  ListChecksInput,
  RequestOptions,
  ReviewAndWaitOptions,
  ReviewContinuation,
  ReviewContinueAccepted,
  ReviewContinueResult,
  ReviewFull,
  ReviewInput,
  ReviewIssues,
  ReviewStarted,
  ReviewExport,
  ReviewFileOptions,
  ListReviewsOptions,
  ReviewFileAndWaitOptions,
  ReviewList,
  ReviewListItem,
  SelectInput,
  TaskAccepted,
  TaskStatus,
  Usage,
  Verification,
  VerificationList,
  VerificationListItem,
  VerifierKind,
  VerifyAndWaitInput,
  VerifyBatchAndWaitInput,
  VerifyAndWaitOptions,
  VerifyBatchInput,
  VerifyInput,
  WaitOptions,
  WarrantyCertificate,
} from "./types.js";

/**
 * The API version this release asks for, sent on every request as
 * `X-Lenz-API-Version`: the response shape with one name for each field.
 * Every method still returns the 2.x names beside the newer ones, with their
 * 2.x values (see `compat.ts`). Releases before 3.0 sent `2026-05-13`; 3.0
 * reads only the `2026-10-11` shape.
 */
// Typed `string`, not the literal, so a later version is not a type change.
export const API_VERSION: string = "2026-10-11";
export const DEFAULT_BASE_URL = "https://lenz.io/api/v1";
const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * Floor on the per-call timeout for `assess`, BOTH forms.
 *
 * The server finds the claims and then runs a 3-model panel inside one
 * synchronous request and divides a single budget between them, so a
 * single-claim call can take as long as a list one. Typical calls answer in
 * ~15s, but a long text can use the server's whole 90s budget. The SDK
 * waits 10s longer than that, so it never gives up on a call the server is
 * still working on.
 *
 * Applied to `assess({ claim })` as well as `assess({ claims })` since 2.12.0.
 * Before that the single form used the 30s default, and a call whose framing
 * was slow could time out client-side AFTER the server had charged it — and a
 * retry with no idempotency key charged again.
 */
const ASSESS_TIMEOUT_MS = 100_000;
/**
 * Floor on the per-call timeout for `extract`.
 *
 * Extraction reads the whole input and enumerates its claims inside one
 * synchronous request. Most calls answer in seconds, but a long input can
 * take well past the 30s default, and a client timeout makes the SDK re-send
 * the call. 150s leaves room above the slowest.
 */
const EXTRACT_TIMEOUT_MS = 150_000;
const AUDIO_EXTRACT_TIMEOUT_MS = 240_000;
/**
 * Floor on the per-call timeout for media uploads (image files) and document URL inputs.
 */
const URL_TIMEOUT_FLOOR_MS = 90_000;
/** Default deadline for `wait`, `verifyAndWait` and `verifyBatchAndWait`. */
const WAIT_DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = [1000, 2000, 4000];
const POLL_BACKOFF_MS = [2000, 4000, 8000];
const POLL_BACKOFF_CAP_MS = 10_000;
// Bounds on the server's `progress.poll_after_seconds` (see `pollHintMs`).
const POLL_HINT_MIN_S = 1;
const POLL_HINT_MAX_S = 30;
// `reviewAndWait`: a review takes minutes, so its polls are never tighter
// than this, whatever the body says.
const REVIEW_POLL_FLOOR_S = 5;
const REVIEW_DEFAULT_TIMEOUT_MS = 600_000;
/**
 * `cancelOnAbort`: the whole wall-clock budget, in ms, of the cancels sent
 * after an abort (one attempt each, no retry, no stated wait; a batch's run
 * concurrently inside it). The call throws its `LenzAbortError` once they
 * have answered or this has passed.
 */
const ABORT_CANCEL_BUDGET = 5_000;

/**
 * 429 codes that throw at once instead of sleeping the stated wait.
 * `review_in_flight` means the account already runs its maximum number of
 * reviews, each of which takes minutes: sleeping inside the call would block
 * the caller silently, so it gets the error and its `retryAfter` instead.
 */
const THROW_AT_ONCE_429_CODES: readonly string[] = ["review_in_flight"];

// Generated at build time from package.json#version — see
// scripts/sync-version.mjs. Keeps the User-Agent in lockstep with the
// published package.
import { VERSION as SDK_VERSION } from "./_version.js";
import {
  normalizeCheckList,
  normalizeReviewList,
  withCheckDefaults,
  withCitecheckDefaults,
  withReviewDefaults,
} from "./reviewDefaults.js";
import {
  normalizeAssess,
  normalizeCheck,
  normalizeCitecheck,
  normalizeBatchAccepted,
  normalizeExtract,
  CANCELLED_SENTENCE,
  normalizeTaskStatus,
  normalizeUsage,
  normalizeReviewContinuation,
  normalizeVerification,
  normalizeVerificationList,
} from "./compat.js";

/**
 * Cross-runtime UUID: the WebCrypto global, present in Node >= 20, browsers,
 * Deno, Bun and Workers. It needs no Node built-in, so the package loads
 * on every one of them. Where `randomUUID` is missing (insecure browser
 * origins, Hermes) a version 4 UUID is built from `getRandomValues`.
 */
async function generateUuid(): Promise<string> {
  const webCrypto = globalThis.crypto;
  if (typeof webCrypto?.randomUUID === "function") return webCrypto.randomUUID();
  if (typeof webCrypto?.getRandomValues !== "function") {
    throw new Error("lenz-io needs WebCrypto (globalThis.crypto) to make an Idempotency-Key.");
  }
  const b = webCrypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * The `Idempotency-Key` for one call: the caller's own key, else (unless the
 * caller opted out with `idempotency: false`) a random one generated once per
 * call and reused across that call's own retries, so a retried request is
 * deduped server-side rather than run twice.
 *
 * Deliberately NOT derived from the request body: the same text sent again
 * later is a new request, and a content-derived key would replay the first
 * answer for 24h.
 */
async function callIdempotencyKey(input: {
  idempotencyKey?: string;
  idempotency?: boolean;
}): Promise<string | undefined> {
  if (input.idempotencyKey !== undefined) return checkedKey(input.idempotencyKey);
  if (input.idempotency === false) return undefined;
  return (await generateUuid()).replace(/-/g, "");
}

/**
 * A caller's `idempotencyKey`, refused before anything is sent when it cannot
 * ride a header (not a string, a line break, a non-ASCII character).
 */
function checkedKey(key: unknown): string {
  if (typeof key !== "string" || (key !== "" && !isHeaderValue(key))) {
    throw argumentError(
      "idempotencyKey must be a string of visible ASCII characters, with spaces and tabs " +
        "only between them (not at either end).",
      "invalid_header",
      "idempotencyKey",
    );
  }
  return key;
}

/**
 * The key of a review or citation check: the caller's, else (unless the
 * caller opted out with `idempotency: false`) a random one. Keyed by default:
 * this client retries a failed POST, and a retry without a key could start a
 * second job. Never derived from the text: the same draft sent again later is
 * a new job.
 */
async function jobIdempotencyKey(input: {
  idempotencyKey?: string;
  idempotency?: boolean;
}): Promise<string | undefined> {
  // A non-empty key wins over `idempotency`; an empty one is no key of the
  // caller's (a random one is made, as before, unless they opted out).
  if (input.idempotencyKey) return checkedKey(input.idempotencyKey);
  if (input.idempotency === false) return undefined;
  return (await generateUuid()).replace(/-/g, "");
}

/**
 * Run a whole `*AndWait` call, stamping its submit's key on any LenzError it
 * throws (a wait's timeout included): resending with that key replays the
 * job already started rather than starting another.
 */
async function withIdempotencyKey<T>(key: string | undefined, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (exc) {
    stampIdempotencyKey(exc, key);
    throw exc;
  }
}

/**
 * `fn(body)` when the client's results carry the 2.x names (the default),
 * else the body as the API sent it (`legacyAliases: false`).
 */
function aliased<T>(client: object, fn: (body: unknown) => unknown, body: T): T {
  return keepRaw(body, (aliasesOn(client) ? fn(body) : body) as T);
}

/** Whether a client (or a copy) was made with `legacyAliases` on. */
function aliasesOn(client: object): boolean {
  return (client as { legacyAliases?: boolean }).legacyAliases !== false;
}

/** The options `withOptions` takes. */
const COPY_OPTION_NAMES: ReadonlySet<string> = new Set([
  "signal",
  "timeoutMs",
  "maxRetries",
  "headers",
  "apiKey",
  // Refused by checkOptions when true; false is harmless, as on a call.
  "cancelOnAbort",
]);

/** A key as the client keeps it: one of only whitespace (or none) is no key, `""`. */
/** `value` without ASCII whitespace (space, tab, line feed, CR, form feed, VT) at its ends. */
function trimAsciiSpace(value: string): string {
  // A loop, not a regex: linear on any input.
  const space = (c: number) => c === 0x20 || (c >= 0x09 && c <= 0x0d);
  let start = 0;
  let end = value.length;
  while (start < end && space(value.charCodeAt(start))) start++;
  while (end > start && space(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}

function usableKey(key: unknown, where: string): string {
  if (typeof key !== "string") return "";
  // Only ASCII whitespace at the ends is dropped (as on the Python SDK; fetch
  // drops it from a header value anyway); empty or whitespace-only is no key.
  // Anything else outside visible ASCII is refused below.
  const trimmed = trimAsciiSpace(key);
  // Inside the key, only visible ASCII can ride an `Authorization` header: a
  // space, a control character or a non-ASCII letter is a pasted key gone
  // wrong, which the server could only refuse. Refused here, before any
  // request, without showing the key.
  if (/[^\x21-\x7e]/.test(trimmed)) {
    throw new LenzInvalidKeyError({
      message: `${where}: the API key contains a character a key never has.`,
      cause:
        "The key has a space, a control character or a non-ASCII character inside it, " +
        "so it cannot be sent in an Authorization header.",
      fix: "Copy the key again from https://lenz.io/api-credentials (a Lenz key is visible ASCII only).",
      docUrl: "https://lenz.io/docs/auth",
    });
  }
  return trimmed;
}

/** Read an env var without assuming a Node `process` exists (browser-safe). */
function envVar(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

/**
 * Where the client may say what it is doing. Every method is optional; the
 * client is silent without one. `console` fits.
 */
export interface LenzLogger {
  /** A retry of a failed attempt, with the reason and the wait. */
  debug?(message: string): void;
  /** A `verifyAndWait` submission: `[lenz-io] Submitted task: <task_id>`. */
  info?(message: string): void;
  /**
   * A `cancelOnAbort` cancel that failed, or that found the run already
   * ended: `[lenz-io] cancelOnAbort: …`, with the job id only.
   */
  warn?(message: string): void;
}

export interface LenzOptions {
  /**
   * The API key (or an OAuth access token). Omitted, `LENZ_API_KEY` is read;
   * an explicit empty or whitespace-only string means no key (the environment
   * is not read), so a call that needs one throws `LenzAuthError`.
   */
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  /** Inject a custom fetch implementation (testing). Defaults to global fetch. */
  fetch?: typeof fetch;
  /**
   * Receives the client's progress lines (`console` works). Without one the
   * client prints nothing; 2.x printed `Submitted task: …` to the console on
   * every `verifyAndWait`.
   */
  logger?: LenzLogger;
  /**
   * Whether results also carry the names and values 2.x returned, computed
   * from the 2026-10-11 response (the 3.x default, `true`). With `false`,
   * each result is exactly what the API sent: no `text` beside `claim` on a
   * pause's options, `verdict` / `confidence` left `null` on a failed
   * `assess` or review row (not `"Error"` / `"low"`), no derived `/me/usage`
   * blocks, and no other 2.x field (the README lists them). Errors, webhooks
   * and the request sent are the same either way. Set once, on the client;
   * a `withOptions` copy keeps it.
   *
   * @deprecated The compatibility layer this option controls (the 2.x names
   * and values, including `"Error"` on a failed `assess` row) will be removed
   * in a future major release (4.0). Set it to `false` to read results as the
   * API sends them, and read a failed row from `status === "failed"` and its
   * `failure` block.
   */
  legacyAliases?: boolean;
}

/**
 * The options of a `withOptions` copy: the request options, plus `apiKey`,
 * the copy's own key.
 */
export interface ClientCopyOptions extends RequestOptions {
  /**
   * The key (or OAuth access token) the copy sends instead of the client's.
   * Only when the property is absent does the copy keep the client's key;
   * given as `undefined`, `null`, `""` or whitespace, the copy has no key (a
   * call that needs one throws `LenzAuthError`). A copy never reads
   * `LENZ_API_KEY`.
   */
  apiKey?: string | null | undefined;
}

interface SendOptions {
  method: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  path: string;
  json?: unknown;
  body?: unknown;
  responseType?: "json" | "bytes";
  query?: Record<
    string,
    string | number | boolean | readonly (string | number | boolean)[] | undefined
  >;
  headers?: Record<string, string>;
  authRequired?: boolean;
  /** Per-call override of the client's `timeoutMs` (each attempt's AbortController). */
  timeoutMs?: number;
  /** Per-call override of the client's `maxRetries`. */
  maxRetries?: number;
  /**
   * Absolute `Date.now()` bound for the whole call: each attempt's timeout is
   * cut to what is left, and a retry whose sleep would reach it is not taken
   * (the last error is thrown instead).
   */
  deadlineAt?: number;
  /**
   * Optional-auth endpoint: don't fail when no key, but DO send the key when
   * we have one. The server returns a caller's own private/hidden rows only to
   * the owning bearer, so `verifications.get` opts in (→ a fresh private claim
   * is retrievable). Purely public reads leave this off so a
   * key never reaches an endpoint that doesn't need it.
   */
  authOptional?: boolean;
  /**
   * A body key that makes an in-flight 409 (`idempotency_conflict`) the
   * caller's answer rather than a reason to retry: when the 409 names it
   * (e.g. `review_id`), it is thrown at once for the caller to read.
   */
  conflictReceipt?: string;

  /**
   * Signals that stop the call (a `withOptions` copy's and the call's own):
   * when one fires, the attempt is aborted, no retry is made and the call
   * throws `LenzAbortError`.
   */
  signals?: readonly AbortSignal[];
  /**
   * Headers from the request options, already merged and checked. Sent
   * after `User-Agent` / `Accept` (replacing either, in any casing) and
   * before `headers`.
   */
  optionHeaders?: HeaderList;
}

/** Headers from request options, in the order they are sent. */
type HeaderList = ReadonlyArray<readonly [string, string]>;

/** The names request options may not set, lowercased. */
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "x-lenz-api-version",
  "idempotency-key",
  "authorization",
  "content-type",
  "content-length",
  "host",
  "transfer-encoding",
]);

const NO_SIGNALS: readonly AbortSignal[] = [];
const NO_HEADERS: HeaderList = [];

/** What a `withOptions` copy adds to every call: its signals and headers. */
interface CopyOptions {
  signals: readonly AbortSignal[];
  headers: HeaderList;
}

/** Each client's copy options; a root client has none. */
const COPY_OPTIONS = new WeakMap<object, CopyOptions>();

/** Which request options a method takes. */
type CallKind =
  /** Every request option (a plain call). */
  | "request"
  /** `signal` and `headers` (`wait`): its `timeoutMs` is the wait's budget. */
  | "wait"
  /** `signal`, `headers` and `maxRetries` (the submit's), for the `*AndWait` calls. */
  | "submitWait";

/** A call's request options, resolved against the client's copy options. */
interface Call {
  /** The copy's signals, then the call's. */
  signals: readonly AbortSignal[];
  /** The copy's headers with the call's merged over them. */
  headers: HeaderList;
  /** The call's own attempt timeout, when it set one. */
  timeoutMs?: number;
  /** The call's own retries, when it set them. */
  maxRetries?: number;
  /**
   * The call's own options, copied when the call was made (its headers
   * object too), so a caller changing its objects later changes nothing:
   * what a nested public call (each page of a `listAll`, a wait's
   * `getStatus`, `verifyBatchAndWait`'s `verifyBatch`) is handed, since it
   * merges the copy's itself.
   */
  own: RequestOptions;
}

/** The longest delay a timer can hold (2^31 - 1 ms, about 24.8 days). */
const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * A per-request timeout: a finite number of ms above 0 and at most
 * `MAX_TIMEOUT_MS`, or not given. `legacy` names a field 2.x already took
 * (the constructor's, the input's), where `null` still means "not given".
 */
function checkTimeoutMs(value: unknown, where: string, legacy = false): void {
  if (value === undefined || (legacy && value === null)) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw argumentError(
      `${where}: timeoutMs must be a finite number of milliseconds above 0 (got ${String(value)}).`,
      "invalid_option",
      "timeoutMs",
    );
  }
  if (value > MAX_TIMEOUT_MS) {
    throw argumentError(
      `${where}: timeoutMs must be at most ${MAX_TIMEOUT_MS} ms, the longest a timer can wait ` +
        `(got ${String(value)}).`,
      "invalid_option",
      "timeoutMs",
    );
  }
}

/**
 * A per-request retry count: a whole number, 0 or more, or not given.
 * `legacy` as for `checkTimeoutMs`.
 */
function checkMaxRetries(value: unknown, where: string, legacy = false): void {
  if (value === undefined || (legacy && value === null)) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw argumentError(
      `${where}: maxRetries must be a whole number, 0 or more (got ${String(value)}).`,
      "invalid_option",
      "maxRetries",
    );
  }
}

function isAbortSignal(value: unknown): value is AbortSignal {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["aborted"] === "boolean" &&
    typeof v["addEventListener"] === "function" &&
    typeof v["removeEventListener"] === "function"
  );
}

function checkHeaders(headers: unknown, where: string): void {
  if (headers === undefined) return;
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
    throw argumentError(
      `${where}: headers must be an object of header names and values.`,
      "invalid_header",
      "headers",
    );
  }
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name)) {
      throw argumentError(
        `${where}: ${JSON.stringify(name)} is not a valid header name.`,
        "invalid_header",
        "headers",
      );
    }
    if (RESERVED_HEADERS.has(name.toLowerCase())) {
      throw argumentError(
        `${where}: the ${name} header is set by the client and cannot be sent as an option ` +
          "(use idempotencyKey for Idempotency-Key and apiKey for Authorization).",
        "invalid_header",
        "headers",
      );
    }
    if (value !== undefined && value !== null && typeof value !== "string") {
      throw argumentError(
        `${where}: the value of header ${name} must be a string, or null to remove it.`,
        "invalid_header",
        "headers",
      );
    }
    if (typeof value === "string" && !isHeaderValue(value)) {
      throw argumentError(
        `${where}: the value of header ${name} must be a string of visible ASCII characters, ` +
          "with spaces and tabs only between them (not at either end), or null.",
        "invalid_header",
        "headers",
      );
    }
  }
}

/** A header name: an RFC 7230 token. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * A header value: visible ASCII, with spaces and tabs only between visible
 * characters (never at either end, which fetch would strip), or empty.
 */
const HEADER_VALUE = /^(?:[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?)?$/;

function isHeaderValue(value: string): boolean {
  return HEADER_VALUE.test(value);
}

/** Checks the request options a method takes, before any key or request. */
function checkOptions(options: unknown, where: string, kind: CallKind): RequestOptions {
  if (options === undefined || options === null) return {};
  if (typeof options !== "object" || Array.isArray(options)) {
    throw argumentError(`${where}: options must be an object.`, "invalid_option", "options");
  }
  const o = options as RequestOptions;
  if (o.signal !== undefined && !isAbortSignal(o.signal)) {
    throw argumentError(`${where}: signal must be an AbortSignal.`, "invalid_option", "signal");
  }
  if (kind === "request") checkTimeoutMs(o.timeoutMs, where);
  if (kind === "wait" && o.maxRetries !== undefined) {
    throw argumentError(
      `${where}: a wait takes no maxRetries (each poll uses the client's); ` +
        "set it on a copy with withOptions({ maxRetries }).",
      "invalid_option",
      "maxRetries",
    );
  }
  if (kind !== "wait") checkMaxRetries(o.maxRetries, where);
  checkHeaders(o.headers, where);
  const cancelOnAbort = (o as { cancelOnAbort?: unknown }).cancelOnAbort;
  // `false` is harmless where the option is not taken; only `true` is refused.
  if (cancelOnAbort !== undefined && !(kind === "request" && cancelOnAbort === false)) {
    if (kind === "request") {
      throw argumentError(
        `${where}: cancelOnAbort is an option of one wait (wait, verifyAndWait, ` +
          "verifyBatchAndWait, reviewAndWait, reviewFileAndWait, continueReviewAndWait, waitForReview, citecheckAndWait, checkAndWait); pass it to the call.",
        "invalid_option",
        "cancelOnAbort",
      );
    }
    if (typeof cancelOnAbort !== "boolean") {
      throw argumentError(
        `${where}: cancelOnAbort must be true or false (got ${String(cancelOnAbort)}).`,
        "invalid_option",
        "cancelOnAbort",
      );
    }
  }
  return o;
}

/**
 * Headers merged without regard to case: a later spelling of a name replaces
 * an earlier one, value and spelling, in the earlier one's place; `null`
 * removes it; `undefined` is not given.
 */
function mergeHeaders(
  base: HeaderList,
  add: Record<string, string | null | undefined> | undefined,
): HeaderList {
  if (!add) return base;
  const out = new Map<string, readonly [string, string]>();
  for (const [name, value] of base) out.set(name.toLowerCase(), [name, value]);
  for (const [name, value] of Object.entries(add)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    // A name set again keeps its place on the wire; its spelling and value change.
    if (value === null) out.delete(lower);
    else out.set(lower, [name, value]);
  }
  return [...out.values()];
}

/** The first of `signals` that has fired, if any. */
function firedSignal(signals: readonly AbortSignal[]): AbortSignal | undefined {
  for (const signal of signals) if (signal.aborted) return signal;
  return undefined;
}

function abortError(signal: AbortSignal): LenzAbortError {
  return new LenzAbortError("The call was aborted by its signal.", { cause: signal.reason });
}

/** Throws `LenzAbortError` when one of `signals` has fired. */
function throwIfAborted(signals: readonly AbortSignal[]): void {
  const fired = firedSignal(signals);
  if (fired) throw abortError(fired);
}

/**
 * The rule at every `catch` a call passes through: when the caller's signal
 * has fired, the error is the abort, never a retry, a timeout or a mapped
 * API error. A `LenzAbortError` already thrown is passed on as it is.
 */
function rethrowIfCallerAbort(signals: readonly AbortSignal[], exc?: unknown): void {
  if (exc instanceof LenzAbortError) throw exc;
  throwIfAborted(signals);
}

/**
 * Links `signals` to one attempt's controller: when one fires, the attempt is
 * aborted. The listeners are removed by `unlink`, so a long-lived signal
 * gathers none.
 */
function linkSignals(
  signals: readonly AbortSignal[],
  controller: AbortController,
): { unlink: () => void } {
  if (signals.length === 0) return { unlink: () => {} };
  const onAbort = () => controller.abort();
  for (const signal of signals) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    unlink: () => {
      for (const signal of signals) signal.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * `promise`, or `LenzAbortError` as soon as one of `signals` fires: for a
 * public method an override may have replaced (a 2.21 `getStatus` or
 * `verifyBatch` ignores the signal).
 */
async function raceAbort<T>(
  promise: Promise<T>,
  signals: readonly AbortSignal[],
  others: ReadonlyArray<Promise<never>> = [],
): Promise<T> {
  if (signals.length === 0) return others.length ? Promise.race([promise, ...others]) : promise;
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_res, rej) => {
    onAbort = () => rej(abortError(firedSignal(signals) ?? signals[0]!));
  });
  // A rejection after the call settled has no reader.
  aborted.catch(() => {});
  const fired = firedSignal(signals);
  if (fired) onAbort();
  else for (const signal of signals) signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted, ...others]);
  } finally {
    for (const signal of signals) signal.removeEventListener("abort", onAbort);
  }
}

type AbortContext = Partial<
  Pick<
    LenzAbortError,
    "taskId" | "taskIds" | "batchId" | "reviewId" | "runId" | "citecheckId" | "checkId"
  >
>;

/** Runs `run`, adding what the call knows to a `LenzAbortError` it throws. */
async function withAbortContext<T>(context: AbortContext, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (exc) {
    if (exc instanceof LenzAbortError) {
      for (const [key, value] of Object.entries(context) as Array<[keyof AbortContext, never]>) {
        if (exc[key] === undefined && value !== undefined) exc[key] = value;
      }
    }
    throw exc;
  }
}

/**
 * The request options of a call, checked and resolved against `client`'s
 * copy options. Throws before any key is made or request sent: a bad value,
 * then, when `checkAbort`, a signal that has already fired.
 */
function resolveCall(
  client: object,
  options: unknown,
  where: string,
  kind: CallKind = "request",
  checkAbort = true,
): Call {
  const o = snapshotOptions(checkOptions(options, where, kind), kind);
  const copy = COPY_OPTIONS.get(client);
  const signals = o.signal
    ? [...(copy?.signals ?? NO_SIGNALS), o.signal]
    : (copy?.signals ?? NO_SIGNALS);
  const call: Call = {
    signals,
    headers: mergeHeaders(copy?.headers ?? NO_HEADERS, o.headers),
    own: o,
  };
  if (o.timeoutMs !== undefined) call.timeoutMs = o.timeoutMs;
  if (o.maxRetries !== undefined) call.maxRetries = o.maxRetries;
  if (checkAbort) throwIfAborted(signals);
  return call;
}

/** The request options a method takes, copied: only the fields given, headers copied too. */
function snapshotOptions(o: RequestOptions, kind: CallKind): RequestOptions {
  const out: RequestOptions = {};
  if (o.signal !== undefined) out.signal = o.signal;
  if (kind === "request" && o.timeoutMs !== undefined) out.timeoutMs = o.timeoutMs;
  if (kind !== "wait" && o.maxRetries !== undefined) out.maxRetries = o.maxRetries;
  if (o.headers !== undefined) out.headers = { ...o.headers };
  return out;
}

/** What a resolved call hands its request. */
function transportOf(
  call: Call,
): Pick<SendOptions, "signals" | "optionHeaders" | "timeoutMs" | "maxRetries"> {
  const t: Pick<SendOptions, "signals" | "optionHeaders" | "timeoutMs" | "maxRetries"> = {
    signals: call.signals,
    optionHeaders: call.headers,
  };
  if (call.timeoutMs !== undefined) t.timeoutMs = call.timeoutMs;
  if (call.maxRetries !== undefined) t.maxRetries = call.maxRetries;
  return t;
}

/** The call's own signal and headers (as copied), for a nested public call; only the ones given. */
function ownOptions(call: Call): RequestOptions {
  const out: RequestOptions = {};
  if (call.own.signal !== undefined) out.signal = call.own.signal;
  if (call.own.headers !== undefined) out.headers = call.own.headers;
  return out;
}

/** The `Idempotency-Key` among `headers`, in any casing, or `undefined`. */
function idempotencyKeyIn(headers: Record<string, string> | undefined): string | undefined {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "idempotency-key" && value) return value;
  }
  return undefined;
}

/**
 * Stamp the call's `Idempotency-Key` on an error it throws, so the caller
 * can resend with the same key. A key already stamped stays.
 *
 * Not only on a LenzError: a response body that breaks off after the headers
 * (the server may well have done the work) throws the runtime's own error, as
 * in 2.x, and it carries the key too. Its class is never changed, so a 2.x
 * `catch` keeps matching it.
 */
function stampIdempotencyKey(exc: unknown, key: string | undefined): void {
  if (!key) return;
  if (exc instanceof LenzError || exc instanceof LenzAbortError) {
    if (exc.idempotencyKey === undefined) exc.idempotencyKey = key;
    return;
  }
  if (exc instanceof Error && !("idempotencyKey" in exc)) {
    try {
      (exc as Error & { idempotencyKey?: string }).idempotencyKey = key;
    } catch {
      // A frozen error object keeps what it has.
    }
  }
}

/** Whether a 409 body names `key` with a non-empty string. */
async function bodyNames(response: Response, key: string): Promise<boolean> {
  try {
    const body: unknown = await response.clone().json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    const value = (body as Record<string, unknown>)[key];
    return typeof value === "string" && value !== "";
  } catch {
    return false;
  }
}

const REVIEW_STATUSES: readonly string[] = [
  "queued",
  "running",
  "assessing",
  "verifying",
  "completed",
  "failed",
  "cancelled",
];

/**
 * Every item of a paginated list, one page request at a time, from the page
 * `first` asks for. Stops after a page that is short or empty, that reaches
 * `total` (`page * page_size >= total`), or that states no usable
 * `page_size`; a response for another page than the one asked for (a server
 * that clamps a page past the end) ends the walk without yielding it. Nothing
 * is fetched before the first item is asked for, and no page ahead of the
 * one being read.
 */
async function* walkPages<T>(
  read: (
    page: number,
  ) => Promise<{ items?: T[]; page_size?: number; page?: number; total?: number }>,
  first: number,
  signals: readonly AbortSignal[] = NO_SIGNALS,
): AsyncGenerator<T, void, undefined> {
  for (let page = first; ; page++) {
    const body = await read(page);
    if (typeof body.page === "number" && body.page !== page) return;
    const items = Array.isArray(body.items) ? body.items : [];
    // The signal stops delivery too, not only the page requests: an item
    // already read is not handed out once it has fired.
    for (const item of items) {
      throwIfAborted(signals);
      yield item;
    }
    const size = body.page_size;
    if (items.length === 0 || typeof size !== "number" || !(size > 0) || items.length < size) {
      return;
    }
    if (typeof body.total === "number" && page * size >= body.total) return;
  }
}

/** The most items a list page may ask for (`GET /verifications` clamps to 1-100). */
const MAX_PAGE_SIZE = 100;

/** A `pageSize`: omitted, or a whole number from 1 to 100, checked before any request. */
function checkPageSize(value: unknown, where: string): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    throw argumentError(
      `${where}: pageSize must be a whole number from 1 to ${MAX_PAGE_SIZE} (got ${shown(value)}).`,
      "invalid_page_size",
      "pageSize",
    );
  }
}

/** A value as an error shows it: `"10"` and `10` read differently. */
function shown(value: unknown): string {
  if (typeof value === "number") return String(value); // NaN, Infinity
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The start page of a `listAll`: a whole number from 1, checked when it is called. */
function startPage(page: number | undefined, method = "listAll"): number {
  const first = page ?? 1;
  if (!Number.isInteger(first) || first < 1) {
    const name = method.replace(/\(\)$/, "");
    throw argumentError(
      `${name} needs a whole start page of 1 or more (got ${String(page)}).`,
      "invalid_page",
      "page",
    );
  }
  return first;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeContentDispositionFilename(filename: string, fallback: string): string {
  // Reject NUL bytes, control characters (\x00-\x1f, \x7f)
  if (hasControlChars(filename)) return fallback;
  // Strip directory paths (/ and \)
  const parts = filename.split(/[/\\]/);
  const base = parts[parts.length - 1]?.trim() ?? "";
  // Reject empty, '.', '..'
  if (!base || base === "." || base === "..") return fallback;
  return base;
}

function parseContentDispositionFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  let parsed: string | null = null;
  const matchRfc5987 = header.match(/filename\*=UTF-8''([^;\s]+)/i);
  if (matchRfc5987 && matchRfc5987[1]) {
    try {
      parsed = decodeURIComponent(matchRfc5987[1]);
    } catch {
      // ignore decode failure and continue to other patterns
    }
  }
  if (!parsed) {
    const matchQuoted = header.match(/filename="([^"]+)"/i);
    if (matchQuoted && matchQuoted[1]) {
      parsed = matchQuoted[1];
    }
  }
  if (!parsed) {
    const matchBare = header.match(/filename=([^;\s]+)/i);
    if (matchBare && matchBare[1]) {
      parsed = matchBare[1];
    }
  }
  if (parsed) {
    return sanitizeContentDispositionFilename(parsed, fallback);
  }
  return fallback;
}

function isBinaryFileSource(val: unknown): val is Blob | ArrayBuffer | Uint8Array {
  if (typeof SharedArrayBuffer !== "undefined" && val instanceof SharedArrayBuffer) return false;
  if (typeof Blob !== "undefined" && val instanceof Blob) return true;
  if (typeof ArrayBuffer !== "undefined" && val instanceof ArrayBuffer) return true;
  if (typeof Uint8Array !== "undefined" && val instanceof Uint8Array) return true;
  return false;
}

/**
 * Validates a binary upload source (`Blob | ArrayBuffer | Uint8Array`), checks
 * that it is non-empty, resolves filename and MIME type, and returns the
 * `uploadBlob` and `filename`.
 */
function resolveUpload(
  file: Blob | ArrayBuffer | Uint8Array,
  filenameOption: string | undefined,
  methodName: string,
): { uploadBlob: Blob; filename: string; isPdf: boolean } {
  if (!isBinaryFileSource(file)) {
    throw argumentError(
      "file must be a Blob, ArrayBuffer, or Uint8Array.",
      "invalid_argument",
      "file",
    );
  }
  const byteLength =
    typeof Blob !== "undefined" && file instanceof Blob
      ? file.size
      : (file as ArrayBuffer | Uint8Array).byteLength;
  if (byteLength === 0) {
    throw argumentError(
      methodName === "reviewFile()"
        ? "file must not be empty."
        : `${methodName}: file is empty (0 bytes).`,
      "invalid_option",
      "file",
    );
  }
  const namedFile =
    typeof file === "object" && file !== null && "name" in file
      ? (file as { name?: unknown }).name
      : undefined;
  const filename =
    filenameOption?.trim() || (typeof namedFile === "string" ? namedFile.trim() : "");
  if (!filename) {
    throw argumentError(
      "filename is required when passing a Blob, Uint8Array, or ArrayBuffer without a name (e.g. { filename: 'draft.docx' }).",
      "invalid_argument",
      "filename",
    );
  }
  const lower = filename.toLowerCase();
  const isDocx = lower.endsWith(".docx");
  const isPdf = lower.endsWith(".pdf");
  const isPng = lower.endsWith(".png");
  const isJpg = lower.endsWith(".jpg") || lower.endsWith(".jpeg");
  const isWebp = lower.endsWith(".webp");
  const isMp3 = lower.endsWith(".mp3");
  const isM4a = lower.endsWith(".m4a");
  const isWav = lower.endsWith(".wav");
  const isOgg = lower.endsWith(".ogg");
  const isWebm = lower.endsWith(".webm");
  if (
    !isDocx &&
    !isPdf &&
    !isPng &&
    !isJpg &&
    !isWebp &&
    !isMp3 &&
    !isM4a &&
    !isWav &&
    !isOgg &&
    !isWebm
  ) {
    const action = methodName === "extractFile()" ? "extraction" : "review";
    throw argumentError(
      `Unsupported file format for ${action}: ${filename}. Only Word (.docx), PDF (.pdf), image (.png, .jpg, .webp), and audio (.mp3, .m4a, .wav, .ogg, .webm) files are supported.`,
      "invalid_argument",
      "filename",
    );
  }

  let uploadBlob: Blob;
  if (typeof Blob !== "undefined" && file instanceof Blob) {
    uploadBlob = file;
  } else {
    let mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (isPdf) {
      mime = "application/pdf";
    } else if (isPng) {
      mime = "image/png";
    } else if (isJpg) {
      mime = "image/jpeg";
    } else if (isWebp) {
      mime = "image/webp";
    } else if (isMp3) {
      mime = "audio/mpeg";
    } else if (isM4a) {
      mime = "audio/mp4";
    } else if (isWav) {
      mime = "audio/wav";
    } else if (isOgg) {
      mime = "audio/ogg";
    } else if (isWebm) {
      mime = "audio/webm";
    }
    uploadBlob = new Blob([file as any], { type: mime });
  }

  return { uploadBlob, filename, isPdf };
}

const MAX_PDF_PAGE = 300;

function checkPdfPageRange(start: unknown, end: unknown, isPdf: boolean, where: string): void {
  if (start !== undefined) {
    if (
      typeof start !== "number" ||
      !Number.isInteger(start) ||
      start < 1 ||
      start > MAX_PDF_PAGE
    ) {
      throw argumentError(
        `${where}: startPage must be an integer between 1 and ${MAX_PDF_PAGE}.`,
        "invalid_argument",
        "startPage",
      );
    }
  }
  if (end !== undefined) {
    if (typeof end !== "number" || !Number.isInteger(end) || end < 1 || end > MAX_PDF_PAGE) {
      throw argumentError(
        `${where}: endPage must be an integer between 1 and ${MAX_PDF_PAGE}.`,
        "invalid_argument",
        "endPage",
      );
    }
  }
  if (typeof start === "number" && typeof end === "number" && start > end) {
    throw argumentError(
      `${where}: startPage must be less than or equal to endPage.`,
      "invalid_argument",
      "startPage",
    );
  }
  if ((start !== undefined || end !== undefined) && !isPdf) {
    throw argumentError(
      `${where}: startPage and endPage are only supported for PDF (.pdf) files.`,
      "invalid_argument",
      start !== undefined ? "startPage" : "endPage",
    );
  }
}

/** THIS `/check` resource: its id and a known status. */
function isCheckBody(body: unknown, checkId: string): body is CheckResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return (
    b["check_id"] === checkId &&
    typeof b["status"] === "string" &&
    ["queued", "running", "verifying", "completed", "failed", "cancelled"].includes(b["status"]) &&
    (b["status"] === "queued" || Array.isArray(b["findings"]))
  );
}

/** THIS citation check: its id, a known status, its three lists, its summary and credits. */
function isCitecheckBody(body: unknown, citecheckId: string): body is Citecheck {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return (
    b["citecheck_id"] === citecheckId &&
    typeof b["status"] === "string" &&
    ["queued", "running", "checking", "completed", "failed", "cancelled"].includes(b["status"]) &&
    Array.isArray(b["citations"]) &&
    Array.isArray(b["citation_issues"]) &&
    Array.isArray(b["citation_failures"]) &&
    isPlainObject(b["summary"]) &&
    isPlainObject(b["credits"])
  );
}

/**
 * Whether a review body represents a full review with its required list(s):
 * either canonical `findings[]` or legacy `issues[]`/`failures[]`/`claims[]`,
 * with no non-full `view` and no present list field holding a non-array value.
 */
function hasReviewLists(b: Record<string, unknown>): boolean {
  if (b["view"] !== undefined && b["view"] !== "full") return false;
  const hasCanonical = Array.isArray(b["findings"]);
  const hasLegacy =
    Array.isArray(b["issues"]) && Array.isArray(b["failures"]) && Array.isArray(b["claims"]);
  if (!hasCanonical && !hasLegacy) return false;
  for (const key of ["findings", "issues", "failures", "claims"]) {
    if (b[key] !== undefined && !Array.isArray(b[key])) return false;
  }
  return true;
}

/** The full view of THIS review: its id, a known status, and its findings/lists. */
function isReviewBody(body: unknown, reviewId: string): body is ReviewFull {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return (
    b["review_id"] === reviewId &&
    typeof b["status"] === "string" &&
    REVIEW_STATUSES.includes(b["status"]) &&
    hasReviewLists(b)
  );
}

/** The statuses a review continuation run can hold. */
const CONTINUATION_STATUSES: readonly string[] = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
];

function isContinuationBlock(v: unknown, expectedRunId?: string): v is ReviewContinuation {
  if (!isPlainObject(v)) return false;
  const runId = v["run_id"];
  const status = v["status"];
  if (typeof runId !== "string" || runId === "") return false;
  if (expectedRunId !== undefined && runId !== expectedRunId) return false;
  if (typeof status !== "string" || !CONTINUATION_STATUSES.includes(status)) return false;
  if (!isPlainObject(v["progress"]) || !isPlainObject(v["credits"])) return false;
  return true;
}

function isContinueAcceptedBody(body: unknown, reviewId: string): body is ReviewContinueAccepted {
  if (!isPlainObject(body)) return false;
  return body["review_id"] === reviewId && isContinuationBlock(body["continuation"]);
}

/** The statuses that end a review or a citation check. */
const JOB_ENDED_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

/** A poll that got no answer to read (it threw). */
const NOT_READ: unique symbol = Symbol("not read");
const CITECHECK_LISTS = ["citations", "citation_issues", "citation_failures"] as const;

/**
 * Whether a cancel answer is the job asked for: its id, a status and its
 * three lists (any status: a cancel answers with whatever state the job is in).
 */
function isJobBody(body: unknown, idField: string, id: string, lists: readonly string[]): boolean {
  if (!isPlainObject(body)) return false;
  const b = body as Record<string, unknown>;
  return (
    b[idField] === id && typeof b["status"] === "string" && lists.every((k) => Array.isArray(b[k]))
  );
}

/**
 * A 200 whose body is not the thing asked for (a proxy page, another job's
 * body): a {@link LenzInvalidResponseError} (so still a `LenzAPIError`) with
 * the answer's status, headers, body and body text.
 */
function unexpectedAnswer(method: string, path: string, body: unknown): LenzInvalidResponseError {
  return invalidShape(
    body,
    `${method} ${path} returned an unexpected response body.`,
    "The answer is not the shape the API documents for this call.",
    "Retry; if it persists, contact support (https://lenz.io/contact) with the request id.",
  );
}

/**
 * A JSON object read from an answer, with a field the SDK reads holding the
 * wrong type (`items: "x"`, `result: 42`): a {@link LenzInvalidResponseError}
 * with the status, headers, body and body text of the answer `from` was read
 * from, instead of a `TypeError` deeper in (or a result of the wrong type).
 */
function wrongType(
  from: unknown,
  method: string,
  path: string,
  field: string,
): LenzInvalidResponseError {
  return invalidShape(
    from,
    `${method} ${path} answered with ${field} of the wrong type.`,
    `The answer is a JSON object, but its ${field} is not what the API documents for this call.`,
    "Check that baseUrl points at the Lenz API and nothing between you rewrites the answer; " +
      "if it persists, contact support (https://lenz.io/contact) with the request id.",
  );
}

/**
 * A top-level call's result, typed with the `httpStatus` and `headers` it
 * carries (set when it was read from its answer: `setRaw`, `keepRaw`,
 * `conflictReceipt`).
 */
function asResult<T>(value: T): Result<T> {
  return value as Result<T>;
}

/**
 * A `completed` poll that carries no `result` (absent or `null`): the run
 * ended, but its verification cannot be read. A
 * {@link LenzInvalidResponseError} with the poll's status, headers and body;
 * the same sentence as the Python SDK.
 */
function noResult(from: unknown): LenzInvalidResponseError {
  const meta = from !== null && typeof from === "object" ? RESPONSE_META.get(from) : undefined;
  const answered = meta !== undefined ? `answered HTTP ${meta.status}` : "answered";
  const err = invalidShape(
    from,
    `The API ${answered} with status completed and no result: the run ended, but its verification cannot be read.`,
    "The poll says the run completed but carries no result block.",
    "Retry the wait; contact support (https://lenz.io/contact) with the request id if this persists.",
  );
  if (from !== null && typeof from === "object") ENDED_UNREADABLE.set(err, from);
  return err;
}

/**
 * A {@link noResult} error, with the poll it was read from: final for a wait
 * (the run ended), never polled again; a batch row's `status_detail` is that
 * poll, read as `getStatus` would have returned it.
 */
const ENDED_UNREADABLE = new WeakMap<object, object>();

/** Whether a status body says `completed` but carries no `result` (absent or `null`). */
function completedWithoutResult(body: unknown): boolean {
  if (!isPlainObject(body)) return false;
  const b = body as Record<string, unknown>;
  return b["status"] === "completed" && (b["result"] === undefined || b["result"] === null);
}

/**
 * Whether `body` (a status, an assess body or row) has a `failure` the SDK
 * cannot read: present, and neither an object nor `null`.
 */
function badFailureBlock(body: unknown): boolean {
  if (!isPlainObject(body)) return false;
  const failure = (body as Record<string, unknown>)["failure"];
  return failure !== undefined && failure !== null && !isPlainObject(failure);
}

/**
 * An `/assess` body read with the 2.x names reads every `failure` in it (its
 * own and each row's): one of the wrong type throws
 * {@link LenzInvalidResponseError}, as any field the SDK reads does.
 */
function checkAssessFailures(client: object, body: unknown): void {
  if (!aliasesOn(client) || !isPlainObject(body)) return;
  if (badFailureBlock(body)) throw wrongType(body, "POST", "/assess", "failure");
  const rows = (body as Record<string, unknown>)["claims"];
  if (!Array.isArray(rows)) return;
  rows.forEach((row, i) => {
    if (badFailureBlock(row)) throw wrongType(body, "POST", "/assess", `claims[${i}].failure`);
  });
}

/**
 * A wait's timeout whose last polls could not be read: their last error
 * becomes the timeout's `cause` (the native `Error.cause`), and the message
 * and cause line say so. Without one, `err` is returned unchanged.
 */
function withUnreadableCause<E extends LenzError>(
  err: E,
  last: LenzInvalidResponseError | undefined,
): E {
  if (last === undefined) return err;
  Object.defineProperty(err, "cause", {
    value: last,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  err.message = `${err.message}; the last polls could not be read`;
  err.cause_ = `The last polls could not be read: ${last.message}`;
  return err;
}

/** A `LenzInvalidResponseError` for the answer `from` (a result read from one) came from. */
function invalidShape(
  from: unknown,
  message: string,
  cause: string,
  fix: string,
): LenzInvalidResponseError {
  const object = from !== null && typeof from === "object" ? from : undefined;
  const meta = object ? RESPONSE_META.get(object) : undefined;
  const text = (object ? RAW_SOURCE.get(object)?.text : undefined) ?? meta?.text;
  const headers = meta?.headers;
  let body: Record<string, unknown> | null = null;
  if (text !== undefined) {
    const parsed: unknown = JSON.parse(text);
    if (isPlainObject(parsed)) body = parsed;
  }
  const err = new LenzInvalidResponseError({
    message,
    cause,
    fix,
    docUrl: "https://lenz.io/docs/errors",
    requestId: headers?.["x-request-id"] ?? "",
    statusCode: meta?.status ?? 0,
    body,
    retryable: null,
  });
  if (headers !== undefined) {
    err.headers = { ...headers };
    err.servedVersion = (headers["x-lenz-api-version"] ?? "").trim();
  }
  err.bodyText = text !== undefined ? clippedBodyText(text) : "";
  return err;
}

/** At most the first `BODY_TEXT_MAX` characters of a body, never half a surrogate pair. */
function clippedBodyText(text: string): string {
  if (text.length <= BODY_TEXT_MAX) return text;
  const last = text.charCodeAt(BODY_TEXT_MAX - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? BODY_TEXT_MAX - 1 : BODY_TEXT_MAX;
  return `${text.slice(0, end)}…`;
}

/**
 * `s` with each lone UTF-16 surrogate replaced by U+FFFD; valid pairs, and a
 * string with none, are returned unchanged. (`String.prototype.toWellFormed`,
 * which not every supported runtime has.)
 */
function wellFormed(s: string): string {
  let out: string | undefined;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdfff) continue;
    if (c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
    }
    out = (out ?? "") + s.slice(out === undefined ? 0 : out.length, i) + "\ufffd";
    // Keep `out` aligned with `s`: one code unit replaced by one.
  }
  return out === undefined ? s : out + s.slice(out.length);
}

/**
 * A request body as JSON, every string (keys too) with its lone surrogates
 * sent as U+FFFD. `JSON.stringify` alone would send a lone surrogate as a
 * `\ud800` escape, which the server cannot store; replaced here, the text the
 * server reads (and any idempotency key it derives from the body) is the same
 * as the Python SDK sends. A body with none is serialised exactly as before.
 */
function jsonBody(json: unknown): string {
  return JSON.stringify(json, function (this: unknown, _key: string, value: unknown) {
    if (typeof value === "string") return wellFormed(value);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const keys = Object.keys(value);
      if (keys.some((k) => wellFormed(k) !== k)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) out[wellFormed(k)] = (value as Record<string, unknown>)[k];
        return out;
      }
    }
    return value;
  });
}

/** A response's headers as a plain object, names in lower case. */
function headersOf(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

/** Where in an answer's body an object was read from: keys and indexes. */
type RawPath = ReadonlyArray<string | number>;

/**
 * For each object a result was read from (the parsed answer and every object
 * nested in it), the answer's body text and where in it the object sits, so a
 * result built from it can say what the API sent before any 2.x name was
 * added.
 */
const RAW_SOURCE = new WeakMap<object, { text: string; path: RawPath }>();

/** The part of `body` at `path`. */
function partAt(body: unknown, path: RawPath): unknown {
  let node: unknown = body;
  for (const step of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[step];
  }
  return node;
}

/**
 * Gives `target` a non-enumerable `raw` getter: a fresh parse of `text` on
 * every read, narrowed to `path` (a deep copy, never shared with the result).
 * An object that carries its own `raw` key keeps it.
 */
function defineRaw(target: object, text: string, path: RawPath): void {
  if (Object.prototype.hasOwnProperty.call(target, "raw") || !Object.isExtensible(target)) return;
  RAW_SOURCE.set(target, { text, path });
  Object.defineProperty(target, "raw", {
    get: () => partAt(JSON.parse(text), path),
    enumerable: false,
    configurable: true,
  });
}

/**
 * Gives `node` (the result, or an object nested in it) its `raw`, and every
 * object nested in it that the body holds at the same place (same key, same
 * index) theirs. `part` is what the body holds at `path`. Lists carry no
 * `raw`; their objects do. An object the SDK added (a default, a 2.x block)
 * has no counterpart in the body and gets none.
 */
function attachRaw(node: unknown, part: unknown, text: string, path: RawPath): void {
  if (Array.isArray(node)) {
    if (!Array.isArray(part)) return;
    node.forEach((item, i) => attachRaw(item, part[i], text, [...path, i]));
    return;
  }
  if (!isPlainObject(node) || !isPlainObject(part)) return;
  defineRaw(node, text, path);
  for (const [key, value] of Object.entries(part)) {
    if (
      value !== null &&
      typeof value === "object" &&
      Object.prototype.hasOwnProperty.call(node, key)
    ) {
      attachRaw(node[key], value, text, [...path, key]);
    }
  }
}

/** A parsed 2xx answer: it and every object in it carry `raw`; it carries the answer's status and headers. */
function setRaw(value: object, text: string, response: Response): void {
  attachRaw(value, value, text, []);
  defineMeta(value, { status: response.status, headers: headersOf(response), text });
}

/** The HTTP status and headers (names in lower case) of the answer a result was read from. */
interface ResponseMetaSource {
  status: number;
  headers: Record<string, string>;
  /** The body as received, when it was one (a receipt built from a 409 has none). */
  text?: string;
  /** Override for `idempotentReplayed` when preserved from an initial submit (e.g. `*AndWait`). */
  idempotentReplayed?: boolean;
}

/** For each top-level result read from an answer, that answer's status and headers. */
const RESPONSE_META = new WeakMap<object, ResponseMetaSource>();

/** Whether `headers` carries `Idempotent-Replayed: true` (case-insensitive on name and value). */
function isIdempotentReplayed(headers: Record<string, string>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "idempotent-replayed") {
      return value.trim().toLowerCase() === "true";
    }
  }
  return false;
}

/**
 * Gives a top-level result non-enumerable `httpStatus`, `headers` (a fresh
 * copy of the headers on each read), and `idempotentReplayed`. An object that
 * carries its own key of any of those names keeps it.
 */
function defineMeta(target: object, meta: ResponseMetaSource): void {
  if (!Object.isExtensible(target)) return;
  const replayed = meta.idempotentReplayed ?? isIdempotentReplayed(meta.headers);
  RESPONSE_META.set(target, meta);
  if (!Object.prototype.hasOwnProperty.call(target, "httpStatus")) {
    Object.defineProperty(target, "httpStatus", {
      value: meta.status,
      enumerable: false,
      configurable: true,
    });
  }
  if (!Object.prototype.hasOwnProperty.call(target, "headers")) {
    Object.defineProperty(target, "headers", {
      get: () => ({ ...meta.headers }),
      enumerable: false,
      configurable: true,
    });
  }
  if (!Object.prototype.hasOwnProperty.call(target, "idempotentReplayed")) {
    Object.defineProperty(target, "idempotentReplayed", {
      value: replayed,
      enumerable: false,
      configurable: true,
    });
  }
}

/**
 * Whether the HTTP response behind `from` carried `Idempotent-Replayed: true`.
 * Reads `RESPONSE_META` so a same-named JSON field on the body cannot mask or
 * spoof the header; falls back to strict `=== true` for plain objects returned
 * by subclass overrides.
 */
function wasIdempotentReplayed(from: object): boolean {
  const meta = RESPONSE_META.get(from);
  if (meta !== undefined) {
    return meta.idempotentReplayed ?? isIdempotentReplayed(meta.headers);
  }
  return (from as { idempotentReplayed?: unknown }).idempotentReplayed === true;
}

/**
 * Sets or updates the non-enumerable `idempotentReplayed` metadata on `target`
 * (e.g. preserving `true` from an initial `202` POST onto the final polled
 * result of a `*AndWait` helper), without overwriting an enumerable key from
 * the server's JSON body.
 */
function setIdempotentReplayed<T>(target: T, replayed: boolean): T {
  if (target === null || typeof target !== "object" || !Object.isExtensible(target)) {
    return target;
  }
  const desc = Object.getOwnPropertyDescriptor(target, "idempotentReplayed");
  if (desc !== undefined && desc.enumerable) return target;
  const existing = RESPONSE_META.get(target);
  if (existing !== undefined) {
    RESPONSE_META.set(target, { ...existing, idempotentReplayed: replayed });
  }
  Object.defineProperty(target, "idempotentReplayed", {
    value: replayed,
    enumerable: false,
    configurable: true,
  });
  return target;
}

/**
 * `to`, a result built from `from` (a parsed answer, or an object in one: a
 * copy with the 2.x names, or with defaults filled), carrying `raw` the way
 * `from` does, down to its nested objects. `key` narrows it to `from[key]`.
 */
function keepRaw<T>(from: unknown, to: T, key?: string): T {
  if (!from || typeof from !== "object" || !to || typeof to !== "object") return to;
  if (to === from && key === undefined) return to;
  // Only a result built from the whole answer is the answer: one read from a
  // part of it (a status's `result`) is a nested object, without them. Kept
  // apart from `raw`, which a body carrying its own `raw` key does not get.
  const meta = key === undefined ? RESPONSE_META.get(from) : undefined;
  if (meta !== undefined) defineMeta(to, meta);
  const source = RAW_SOURCE.get(from);
  if (source === undefined) return to;
  const path = key === undefined ? source.path : [...source.path, key];
  attachRaw(to, partAt(JSON.parse(source.text), path), source.text, path);
  return to;
}

/**
 * A failed `verifyBatchAndWait` row with a non-enumerable `error`: the error
 * that ended its polling (kept out of `JSON.stringify`, a spread and a
 * deep-equal).
 */
function withRowError(row: BatchItemResult, error: LenzError): BatchItemResult {
  Object.defineProperty(row, "error", {
    value: error,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return row;
}

/**
 * A receipt read from a 409 that names the job: its `raw` that 409's body,
 * its `httpStatus` and `headers` that 409's, and `settledByConflict` true.
 */
function conflictReceipt<T extends object>(receipt: T, exc: LenzError): T {
  if (exc.body) defineRaw(receipt, JSON.stringify(exc.body), []);
  defineMeta(receipt, { status: exc.statusCode, headers: { ...(exc.headers ?? {}) } });
  return settled(receipt, true);
}

/**
 * Gives a `review` / `citecheck` receipt a non-enumerable `settledByConflict`:
 * `true` when a 409 `idempotency_conflict` naming the job settled the call,
 * `false` on the 202 that accepted it.
 */
function settled<T extends object>(receipt: T, byConflict: boolean): T {
  if (
    Object.isExtensible(receipt) &&
    !Object.prototype.hasOwnProperty.call(receipt, "settledByConflict")
  ) {
    Object.defineProperty(receipt, "settledByConflict", {
      value: byConflict,
      enumerable: false,
      configurable: true,
    });
  }
  return receipt;
}

/** Whether `value` is a fetch `Response` (or looks enough like one to read). */
function isResponse(value: unknown): value is Response {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Response).status === "number" &&
    typeof (value as Response).text === "function" &&
    typeof (value as Response).headers?.get === "function"
  );
}

/** A 2xx whose body broke off or did not decode: the answer was lost on the way. */
function bodyLost(
  method: string,
  path: string,
  response: Response,
  exc: unknown,
): LenzConnectionError {
  const err = new LenzConnectionError(
    {
      message: `${method} ${path} answered HTTP ${response.status}, but its body was lost: ${String(exc)}`,
      cause: String(exc),
      fix:
        "The request reached the server: resend a paid call with the same key " +
        "(idempotencyKey: err.idempotencyKey) to get the same answer without running it twice.",
      docUrl: "https://lenz.io/docs/errors",
      requestId: response.headers.get("X-Request-ID") ?? "",
    },
    { cause: exc },
  );
  err.headers = headersOf(response);
  err.servedVersion = response.headers.get("X-Lenz-API-Version")?.trim() ?? "";
  recordTransportFailure(err);
  return err;
}

/** The most of a non-JSON body an error keeps. */
const BODY_TEXT_MAX = 1000;

/** Why an answer below 400 is not a Lenz answer. */
type InvalidKind = "not_json" | "not_object" | "empty" | "redirect" | "not_docx";

/** An answer below 400 that is not a Lenz answer: a redirect, or a 2xx that is not a JSON object. */
function invalidResponse(
  method: string,
  path: string,
  response: Response,
  text: string,
  exc: unknown,
  kind: InvalidKind = "not_json",
): LenzInvalidResponseError {
  const status = response.status;
  const messages: Record<InvalidKind, [string, string]> = {
    not_json: [
      `${method} ${path} answered HTTP ${status} with a body that is not JSON.`,
      `The body (${response.headers.get("content-type") ?? "no content type"}) did not parse as JSON.`,
    ],
    not_object: [
      `${method} ${path} answered HTTP ${status} with JSON that is not a JSON object.`,
      "The body parsed as JSON, but as an array, a string, a number, a boolean or null; every Lenz answer is an object.",
    ],
    empty: [
      `${method} ${path} answered HTTP ${status} with an empty body.`,
      "Every Lenz endpoint this client calls answers with a JSON object; this answer had none.",
    ],
    redirect: [
      `${method} ${path} answered with a redirect (HTTP ${status || "3xx"}).`,
      `The Lenz API never redirects; something between you and it did${
        response.headers.get("location") ? ` (to ${response.headers.get("location")})` : ""
      }. The redirect was not followed.`,
    ],
    not_docx: [
      `${method} ${path} answered HTTP ${status} with an invalid .docx payload.`,
      "Expected a .docx ZIP payload starting with PK\\x03\\x04 signature.",
    ],
  };
  const err = new LenzInvalidResponseError(
    {
      message: messages[kind][0],
      cause: messages[kind][1],
      fix:
        "Check that baseUrl points at the Lenz API and nothing between you rewrites the answer; " +
        "if it persists, contact support (https://lenz.io/contact) with the request id.",
      docUrl: "https://lenz.io/docs/errors",
      requestId: response.headers.get("X-Request-ID") ?? "",
      statusCode: response.status,
      retryable: null,
    },
    exc === undefined ? undefined : { cause: exc },
  );
  err.headers = headersOf(response);
  err.servedVersion = response.headers.get("X-Lenz-API-Version")?.trim() ?? "";
  err.bodyText = clippedBodyText(text);
  return err;
}

/**
 * The errors a request's transport raised (a body that broke off or did not
 * decode), remembered without touching them (a frozen error included), so a
 * poll loop can tell them from a programming error. The request still throws
 * them as they are.
 */
const TRANSPORT_FAILURES = new WeakSet<object>();

function recordTransportFailure(exc: unknown): void {
  if ((typeof exc === "object" && exc !== null) || typeof exc === "function") {
    TRANSPORT_FAILURES.add(exc as object);
  }
}

/**
 * Whether a poll's error is worth polling again for: a Lenz answer, or a
 * transport failure. A thrown primitive is read as one too: a stream can
 * reject with one and it cannot be remembered. Any other object that is not
 * a `LenzError` is a programming error (an override's bug), and ends a wait.
 */
function isPollableError(exc: unknown): boolean {
  // A call's own refusal of an argument is not an answer: waiting does not change it.
  if (exc instanceof LenzError) return !ARGUMENT_ERRORS.has(exc);
  if ((typeof exc === "object" && exc !== null) || typeof exc === "function") {
    return TRANSPORT_FAILURES.has(exc as object);
  }
  return true;
}

/** Whether `exc` is a call's own refusal of an argument (see `argumentError`). */
function isArgumentError(exc: unknown): boolean {
  return typeof exc === "object" && exc !== null && ARGUMENT_ERRORS.has(exc);
}

/**
 * A batch poll's answer that ends the whole wait: the call's own refusal of an
 * id, a refused key, or a programming error. Never the caller's abort, which
 * is handled after the round.
 */
function isFatalPollError(exc: unknown): boolean {
  if (exc instanceof LenzAbortError) return false;
  return isArgumentError(exc) || exc instanceof LenzAuthError || !isPollableError(exc);
}

function isRateLimit(exc: unknown): boolean {
  return exc instanceof LenzError && exc.statusCode === 429;
}

/**
 * An id as it goes into a request path, or `null` when it cannot name one
 * thing: empty, `.` or `..` (a path segment that climbs or stays put), or text
 * `encodeURIComponent` refuses (a lone surrogate). Any other id is encoded
 * exactly as before.
 */
function pathId(id: string): string | null {
  if (!id || id === "." || id === "..") return null;
  try {
    return encodeURIComponent(id);
  } catch {
    return null;
  }
}

/**
 * The errors a call raised itself, before sending, for an argument it cannot
 * use. Kept apart so the poll loops can tell them from a failed poll: waiting
 * does not change them.
 */
const ARGUMENT_ERRORS = new WeakSet<object>();

type ArgumentCode = UsageErrorCode;

/**
 * The error of a bad argument, raised before any request: a
 * `LenzValidationError` (so still an `Error`) with `statusCode` 0, no `body`,
 * `code` (`invalid_argument` unless a closer code is given) and `param`, the
 * argument it names (`"pageSize"`, `"claims[2]"`), when there is one.
 */
function argumentError(
  message: string,
  code: ArgumentCode = "invalid_argument",
  param?: string,
): LenzValidationError {
  const err = new LenzValidationError({ message, code });
  if (param !== undefined) err.param = param;
  ARGUMENT_ERRORS.add(err);
  return err;
}

/**
 * Refuses an argument that must be an object (an input, options) and is not
 * one (`null`, a string, nothing at all), before it is read: a
 * `LenzValidationError` (`invalid_argument`, or `invalid_option` for
 * options; `param` the argument's name),
 * never a `TypeError` from inside.
 */
function requireObject(value: unknown, where: string, param: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    // Options are `invalid_option`, as `checkOptions` says of them.
    throw argumentError(
      `${where}: ${param} must be an object.`,
      param === "options" ? "invalid_option" : "invalid_argument",
      param,
    );
  }
}

/**
 * A wait's budget (`timeoutMs` of a wait): not given, or a finite number of
 * ms. `NaN` would poll without pause and `Infinity` or a string never time
 * out, so they are refused before any request. 0 or less reads once.
 */
function checkWaitBudget(value: unknown, where: string): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw argumentError(
      `${where}: timeoutMs must be a finite number of milliseconds (got ${shown(value)}).`,
      "invalid_option",
      "timeoutMs",
    );
  }
}

/** `task_id` → `taskId`: an id's name as the method's parameter. */
function camelName(field: string): string {
  return field.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

/** `pathId`, or the local error a call throws instead of sending a request. */
function requirePathId(method: string, field: string, id: string): string {
  const encoded = typeof id === "string" ? pathId(id) : null;
  if (encoded !== null) return encoded;
  throw argumentError(
    id || (typeof id !== "string" && id !== undefined && id !== null)
      ? `${method}() was given an invalid ${field}.`
      : `${method}() requires a non-empty ${field}.`,
    "invalid_id",
    camelName(field),
  );
}

/**
 * An id the API handed back in an acceptance body (`from`, the answer it was
 * read from), checked before any poll uses it. One it cannot be polled by is a
 * bad answer from the server (not a mistake of the caller's), so a
 * {@link LenzInvalidResponseError} (a `LenzAPIError`) with that answer's
 * status, headers, request id and body, raised at once.
 */
function acceptedId(field: string, id: unknown, from: unknown): string {
  if (typeof id === "string" && pathId(id) !== null) return id;
  throw invalidShape(
    from,
    `The API accepted the request with an invalid ${field}.`,
    `The acceptance body carries no usable ${field}.`,
    "Retry the request; contact support with the request id if this persists.",
  );
}

/** Sleeps `ms`; rejects with `LenzAbortError` as soon as one of `signals` fires. */
function sleep(ms: number, signals: readonly AbortSignal[] = NO_SIGNALS): Promise<void> {
  if (signals.length === 0) return new Promise((res) => setTimeout(res, ms));
  return new Promise((res, rej) => {
    const fired = firedSignal(signals);
    if (fired) {
      rej(abortError(fired));
      return;
    }
    const unlink = () => {
      for (const signal of signals) signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      clearTimeout(timer);
      unlink();
      rej(abortError(firedSignal(signals) ?? signals[0]!));
    };
    const timer = setTimeout(() => {
      unlink();
      res();
    }, ms);
    for (const signal of signals) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function retrySleepMs(attempt: number): number {
  return RETRY_BACKOFF_MS[Math.min(attempt, RETRY_BACKOFF_MS.length - 1)] ?? 4000;
}

/**
 * Seconds the server says to wait, or `null` if it didn't say.
 *
 * Header first, then the body — `reset_in_seconds` (the 429 shapes), then
 * `retry_after` (the 503 shapes). Returns `null` — not `0` — when none of
 * them states a wait, so the caller can tell "server stated no wait" from
 * "server said wait 0 seconds" and fall back to its own backoff.
 *
 * Reads the body off a `clone()`: the original response is consumed once by
 * `response.text()` on the throw path, and a `Response` body can only be read
 * once. The clone keeps the Python SDK's body-fallback behavior available here
 * without stealing it — parity between the two SDKs is a stated invariant, and
 * every 429 carrying its wait only in the body (a proxy stripping the header,
 * a future endpoint) would otherwise burn the whole retry ladder in Node while
 * Python raised on the first call.
 */
async function statedRetryAfterSeconds(response: Response): Promise<number | null> {
  let raw: unknown = response.headers.get("Retry-After");
  if (raw === null || String(raw).trim() === "") {
    try {
      const body: unknown = await response.clone().json();
      const bag = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
      // 429 shapes carry `reset_in_seconds`; the 503 shapes carry the wait
      // under `retry_after`. Fall through on an EMPTY value too, not just on
      // null/undefined — `??` alone would let `reset_in_seconds: ""` mask a
      // real `retry_after`, which is not what the Python SDK does.
      // `retry_after_seconds` is the /review endpoints' name for the same wait.
      let candidate: unknown = null;
      for (const key of ["reset_in_seconds", "retry_after", "retry_after_seconds"]) {
        candidate = bag ? bag[key] : null;
        if (candidate !== null && candidate !== undefined && String(candidate).trim() !== "") break;
      }
      raw = candidate ?? null;
    } catch {
      // A non-JSON body is not exceptional — fall back to backoff.
      return null;
    }
  }
  if (raw === null || raw === undefined || String(raw).trim() === "") return null;
  const n = Number(raw);
  // Floored at zero: `Retry-After: -5` is malformed, and a negative delay
  // triggers a TimeoutNegativeWarning on stderr.
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

/**
 * Whether `verify` / `verifyBatch` send a `webhook_url`. An unset, empty or
 * blank one is left out, which means the credential's default URL, as it did
 * in 2.x (where the API read `""` that way); the API version this release
 * asks for reads a blank value as "no webhook", so it is never sent.
 */
function sendsWebhookUrl(url: unknown): boolean {
  return typeof url === "string" ? url.trim() !== "" : Boolean(url);
}

/**
 * The wait options of `verifyAndWait` / `verifyBatchAndWait`: the second
 * argument's, field by field, else the ones 2.x read from the input.
 */
function waitOptions(
  input: { timeoutMs?: number; onProgress?: OnProgress },
  opts: WaitOptions,
  where: string,
): { timeoutMs: number; onProgress: OnProgress | undefined } {
  checkWaitBudget(opts.timeoutMs, where);
  if (opts.timeoutMs === undefined || opts.timeoutMs === null) {
    checkWaitBudget(input.timeoutMs, `${where} input`);
  }
  return {
    timeoutMs: opts.timeoutMs ?? input.timeoutMs ?? WAIT_DEFAULT_TIMEOUT_MS,
    onProgress: opts.onProgress ?? input.onProgress,
  };
}

/** Whether a value is text with something in it besides whitespace. */
function hasText(value: unknown): value is string {
  return typeof value === "string" && !BLANK.test(value);
}

/**
 * Empty or whitespace only, by the API's own rule (Python's `str.strip()`):
 * Unicode White_Space plus the separators U+001C-U+001F; a BOM (U+FEFF) is
 * not whitespace there, so it is content here too.
 */
/* eslint-disable no-control-regex -- U+001C-U+001F match Python's str.isspace() (excludes U+FEFF BOM). */
const BLANK = /^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;

const API_WHITESPACE =
  /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
/* eslint-enable no-control-regex */

function isApiWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x1f) ||
    code === 0x85 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

/** Strip leading/trailing whitespace using the API's own rule (Python's `str.strip()`), in O(n). */
function stripApiWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isApiWhitespaceCode(value.charCodeAt(start))) start++;
  while (end > start && isApiWhitespaceCode(value.charCodeAt(end - 1))) end--;
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

/**
 * The text of `claim` / `text`: whichever carries content, `claim` first (the
 * API does the same), else what was given.
 */
function claimText(input: { claim?: string; text?: string }): string | undefined {
  if (hasText(input.claim)) return input.claim;
  if (hasText(input.text)) return input.text;
  return input.claim || input.text;
}

/**
 * Refuses a blank input before anything is sent: the API would only answer
 * 422. A `LenzValidationError` with the sentence of that operation's 422 in
 * the API's own words (`"claim is required."`), whatever `legacyAliases`
 * says, and the local `code` (the same on the Python SDK), `statusCode` 0
 * and no `body`, since no request was made. The sentences are the
 * `BLANK_SENTENCES`, shared with the Python SDK.
 */
function blankInput(
  sentence: string,
  code: UsageErrorCode,
  fix: string,
  param: string,
): LenzValidationError {
  const err = argumentError(sentence, code, param);
  err.cause_ = sentence;
  err.fix = fix;
  err.docUrl = "https://lenz.io/docs/errors";
  return err;
}

/** The text `verify` sends: `claim`, else `text`; refused when blank or absent. */
function verifyText(input: VerifyInput): string {
  const text = claimText(input);
  if (!hasText(text)) {
    throw blankClaim("Pass the claim to check as `claim`.", "blank_input", !claimGiven(input));
  }
  return text;
}

/** Whether `claim` or `text` is in the input at all (`undefined` is absent: JSON drops it). */
function claimGiven(input: { claim?: unknown; text?: unknown }): boolean {
  return input.claim !== undefined || input.text !== undefined;
}

/**
 * The API's own 422 sentence (the canonical shape's `detail`) for a blank
 * input, by operation, used as the message of the local refusal in both
 * modes. The same strings as the Python SDK's. A field that is absent from
 * the body (not just blank) gets the API's schema sentence, `"<field>: Field
 * required"`.
 */
const BLANK_SENTENCES = {
  /** `POST /verify`, `POST /assess`: a blank `claim` / `text`. */
  claim: "claim is required.",
  /** A field the body does not carry at all (`claim`, `claims`, `message`, `text`). */
  absent: (field: string) => `${field}: Field required`,
  /**
   * `POST /verify/{task_id}/select` with an empty list: the API says
   * `claims` whichever of `claims` / `texts` was sent (the `param` names it).
   */
  list: "claims is required.",
  /** `POST /assess`: a blank item. */
  item: (i: number) => `claims[${i}] is blank.`,
  /** `POST /review`: a blank `text`. */
  review: "text: send the draft, or one public http(s) URL.",
  /** `POST /citecheck` with neither `text` nor `pairs`. */
  citecheck: "payload: Value error, send exactly one of text and pairs",
} as const;

/**
 * A blank `claim` (`blank_input`, `"claim is required."`), or, with no
 * `claim` / `text` in the body at all, the API's `"claim: Field required"`
 * (`blank_input`, or `empty_list` beside an empty `claims` list, which the
 * API reads as absent).
 */
function blankClaim(
  fix: string,
  code: "blank_input" | "empty_list" = "blank_input",
  absent = false,
): LenzValidationError {
  if (!absent) return blankInput(BLANK_SENTENCES.claim, "blank_input", fix, "claim");
  return blankInput(
    BLANK_SENTENCES.absent("claim"),
    code,
    fix,
    code === "empty_list" ? "claims" : "claim",
  );
}

/** The camelCase names a batch item takes beside its 2.x snake_case ones. */
const BATCH_ITEM_ALIASES: Readonly<Record<string, string>> = {
  sourceUrl: "source_url",
  webhookUrl: "webhook_url",
};

/** The camelCase names a citation pair takes beside its 2.x snake_case ones. */
const CITATION_PAIR_ALIASES: Readonly<Record<string, string>> = {
  citedTitle: "cited_title",
  citedAuthors: "cited_authors",
  citedYear: "cited_year",
  citedJournal: "cited_journal",
  sourceText: "source_text",
  publishedDate: "published_date",
};

const CHECK_REVIEW_INDEX_ALIASES: Readonly<Record<string, string>> = {
  reviewIndex: "review_index",
};

const CHECK_REVIEW_ID_ALIASES: Readonly<Record<string, string>> = {
  reviewId: "review_id",
};

const nullOrUndefinedIsAbsent: IsAbsent = (_snake, value) => value === undefined || value === null;

const SUPPLIED_SOURCE_ALIASES: Readonly<Record<string, string>> = {
  publishedDate: "published_date",
};

const INPUT_SUPPLIED_SOURCES_ALIASES: Readonly<Record<string, string>> = {
  suppliedSources: "supplied_sources",
};

/**
 * Normalizes supplied_sources array for wire transmission, mapping camelCase
 * publishedDate to published_date if present.
 */
function normalizeSuppliedSources(
  sources: unknown,
  where = "suppliedSources",
  param = "suppliedSources",
): unknown {
  if (!Array.isArray(sources)) return sources;
  return sources.map((s, i) => {
    if (s === null || typeof s !== "object" || Array.isArray(s)) return s;
    const item = s as Record<string, unknown>;
    checkAliases(
      item,
      SUPPLIED_SOURCE_ALIASES,
      `${where} suppliedSources[${i}]`,
      undefinedIsAbsent,
      `${param}[${i}]`,
    );
    return toWireNames(item, SUPPLIED_SOURCE_ALIASES);
  });
}

const REVIEW_CONTEXT_MAX = 1500;

function isBareUrl(text: string): boolean {
  const stripped = stripApiWhitespace(text);
  if (!stripped || API_WHITESPACE.test(stripped)) return false;
  const lower = stripped.toLowerCase();
  if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false;
  try {
    return Boolean(new URL(stripped).hostname);
  } catch {
    return false;
  }
}

function resolveReviewContext(
  input: { text: string; context?: string | null },
  where: string,
): string | undefined {
  const raw: unknown = input.context;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw argumentError(`${where}: context must be a string.`, "invalid_argument", "context");
  }
  const trimmed = stripApiWhitespace(raw);
  const codePoints = Array.from(trimmed).length;
  if (codePoints === 0 || codePoints > REVIEW_CONTEXT_MAX) {
    throw argumentError(
      `${where}: context must be 1 to ${REVIEW_CONTEXT_MAX} characters after trimming.`,
      "invalid_argument",
      "context",
    );
  }
  if (typeof input.text === "string" && isBareUrl(input.text)) {
    throw argumentError(
      `${where}: context is not supported when text is a URL.`,
      "conflicting_input",
      "context",
    );
  }
  return trimmed;
}

const INPUT_EXCLUDE_SOURCES_ALIASES: Readonly<Record<string, string>> = {
  excludeSources: "exclude_sources",
};

const MAX_EXCLUDE_SOURCES = 20;

function resolveExcludeSources(
  input: Record<string, unknown>,
  where: string,
  param = "excludeSources",
): string[] | undefined {
  checkAliases(input, INPUT_EXCLUDE_SOURCES_ALIASES, where, nullOrUndefinedIsAbsent, param);
  const raw = input["exclude_sources"] ?? input["excludeSources"];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    throw argumentError(
      `${where}: excludeSources must be an array of URLs, DOIs, or domains.`,
      "invalid_argument",
      param,
    );
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item: unknown = raw[i];
    if (typeof item !== "string") {
      throw argumentError(
        `${where}: ${param}[${i}] must be a string.`,
        "invalid_argument",
        `${param}[${i}]`,
      );
    }
    out.push(item);
  }
  if (out.length > MAX_EXCLUDE_SOURCES) {
    throw argumentError(
      `${where}: excludeSources accepts at most ${MAX_EXCLUDE_SOURCES} entries.`,
      "invalid_argument",
      param,
    );
  }
  return out;
}

const VALID_REVIEW_VERIFIERS: ReadonlySet<string> = new Set([
  "fact",
  "citation",
  "math",
  "visual",
  "logic",
  "reference",
]);

function resolveVerifiers(
  input: Record<string, unknown>,
  where: string,
): VerifierKind[] | undefined {
  const raw = input["verifiers"];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw argumentError(
      `${where}: verifiers must be a non-empty array of valid verifiers ("fact", "citation", "math", "visual", "logic", "reference").`,
      "invalid_argument",
      "verifiers",
    );
  }
  const seen = new Set<string>();
  const out: VerifierKind[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !VALID_REVIEW_VERIFIERS.has(item)) {
      throw argumentError(
        `${where}: verifiers must contain only "fact", "citation", "math", "visual", "logic", or "reference" (got ${shown(item)}).`,
        "invalid_argument",
        "verifiers",
      );
    }
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item as VerifierKind);
    }
  }
  return out;
}

const VALID_CHECK_LIST_VERIFIERS: ReadonlySet<string> = new Set([
  "fact",
  "citation",
  "math",
  "logic",
]);
const VALID_CHECK_LIST_STATUSES: ReadonlySet<string> = new Set([
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
const VALID_CERTIFICATE_STATUSES: ReadonlySet<string> = new Set([
  "covered",
  "pending_timestamp",
  "withdrawn",
]);

function checkOptionalPage(value: unknown, where: string): number {
  if (value === undefined) return 1;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw argumentError(
      `${where}: page must be a whole number of 1 or more (got ${shown(value)}).`,
      "invalid_page",
      "page",
    );
  }
  return value;
}

function checkOptionalNonEmptyString(
  value: unknown,
  param: string,
  where: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw argumentError(
      `${where}: ${param} must be a non-empty string (got ${shown(value)}).`,
      "invalid_argument",
      param,
    );
  }
  return value.trim();
}

const MAX_CHECKS_ALIASES: Readonly<Record<string, string>> = {
  maxChecks: "max_checks",
};

const RUN_ID_ALIASES: Readonly<Record<string, string>> = {
  runId: "run_id",
};

const CONTINUE_ITEM_IDS_ALIASES: Readonly<Record<string, string>> = {
  itemIds: "item_ids",
};

const IDEMPOTENCY_KEY_ALIASES: Readonly<Record<string, string>> = {
  idempotencyKey: "idempotency_key",
};

function resolveRunId(input: Record<string, unknown>, where: string): string | undefined {
  checkAliases(input, RUN_ID_ALIASES, where, undefinedIsAbsent, "runId");
  const raw = input["run_id"] !== undefined ? input["run_id"] : input["runId"];
  return checkOptionalNonEmptyString(raw, "runId", where);
}

function resolveContinueItemIds(
  input: Record<string, unknown>,
  where: string,
): string[] | undefined {
  checkAliases(input, CONTINUE_ITEM_IDS_ALIASES, where, undefinedIsAbsent, "itemIds");
  const raw = input["item_ids"] !== undefined ? input["item_ids"] : input["itemIds"];
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw argumentError(
      `${where}: itemIds must be a non-empty array of item_id strings.`,
      "invalid_argument",
      "itemIds",
    );
  }
  if (raw.length > 200) {
    throw argumentError(
      `${where}: itemIds accepts at most 200 items (got ${raw.length}).`,
      "invalid_argument",
      "itemIds",
    );
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== "string" || !item.trim()) {
      throw argumentError(
        `${where}: itemIds[${i}] must be a non-empty string (got ${shown(item)}).`,
        "invalid_argument",
        `itemIds[${i}]`,
      );
    }
    out.push(item.trim());
  }
  return out;
}

function resolveContinueMaxChecks(
  input: Record<string, unknown>,
  where: string,
): number | undefined {
  checkAliases(input, MAX_CHECKS_ALIASES, where, undefinedIsAbsent, "maxChecks");
  const value = input["max_checks"] !== undefined ? input["max_checks"] : input["maxChecks"];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw argumentError(
      `${where}: maxChecks must be an integer >= 1.`,
      "invalid_argument",
      "maxChecks",
    );
  }
  return value;
}

function continueReviewBody(
  options: ContinueReviewOptions | undefined,
  where: string,
): Record<string, unknown> {
  if (!options) return {};
  const rec = options as unknown as Record<string, unknown>;
  checkAliases(rec, IDEMPOTENCY_KEY_ALIASES, where, undefinedIsAbsent, "idempotencyKey");
  const itemIds = resolveContinueItemIds(rec, where);
  const verifiers = resolveVerifiers(rec, where);
  if (itemIds !== undefined && verifiers !== undefined) {
    throw argumentError(
      `${where}: cannot combine itemIds and verifiers.`,
      "conflicting_input",
      "itemIds",
    );
  }
  const maxChecks = resolveContinueMaxChecks(rec, where);
  const body: Record<string, unknown> = {};
  if (itemIds !== undefined) body.item_ids = itemIds;
  if (verifiers !== undefined) body.verifiers = verifiers;
  if (maxChecks !== undefined) body.max_checks = maxChecks;
  return body;
}

function resolveMaxChecks(input: Record<string, unknown>, where: string): number | undefined {
  checkAliases(input, MAX_CHECKS_ALIASES, where, undefinedIsAbsent, "maxChecks");
  const value = input["max_checks"] !== undefined ? input["max_checks"] : input["maxChecks"];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw argumentError(
      `${where}: maxChecks must be an integer >= 0.`,
      "invalid_argument",
      "maxChecks",
    );
  }
  return value;
}

function resolveSuppliedSources(
  input: Record<string, unknown>,
  where: string,
  param = "suppliedSources",
  itemParamPrefix = param,
): unknown {
  checkAliases(input, INPUT_SUPPLIED_SOURCES_ALIASES, where, undefinedIsAbsent, param);
  const sources =
    input["supplied_sources"] !== undefined ? input["supplied_sources"] : input["suppliedSources"];
  if (sources === undefined || sources === null) return undefined;
  return normalizeSuppliedSources(sources, where, itemParamPrefix);
}

/**
 * Equal for an alias pair: `Object.is` (so `NaN` equals `NaN`), with arrays
 * equal element by element, in order, and plain objects compared by their
 * wire-normalized keys and values at any depth.
 */
function sameAliasValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => sameAliasValue(v, b[i]));
  }
  if (
    Object.prototype.toString.call(a) === "[object Object]" &&
    Object.prototype.toString.call(b) === "[object Object]"
  ) {
    const wa = toWireNames(a as Record<string, unknown>, SUPPLIED_SOURCE_ALIASES);
    const wb = toWireNames(b as Record<string, unknown>, SUPPLIED_SOURCE_ALIASES);
    const ka = Object.keys(wa).filter((k) => wa[k] !== undefined);
    const kb = Object.keys(wb).filter((k) => wb[k] !== undefined);
    return (
      ka.length === kb.length &&
      ka.every((k) => Object.hasOwn(wb, k) && sameAliasValue(wa[k], wb[k]))
    );
  }
  return Object.is(a, b);
}

/** Whether a value counts as not given. */
type IsAbsent = (snake: string, value: unknown) => boolean;

/** On a citation pair only `undefined` is absent: anything else is sent. */
const undefinedIsAbsent: IsAbsent = (_snake, value) => value === undefined;

/**
 * On a batch item, a value 2.x ignored is absent: `undefined` or `null`, an
 * empty `source_url` (left out either way), and a `webhook_url` it did not
 * send (empty or blank).
 */
const batchItemAbsent: IsAbsent = (snake, value) => {
  if (value === undefined || value === null) return true;
  if (snake === "source_url") return value === "";
  if (snake === "webhook_url") return !sendsWebhookUrl(value);
  return false;
};

/**
 * Throws when an input gives both spellings of a field with different
 * values. Only the alias pairs are checked.
 */
function checkAliases(
  input: Record<string, unknown>,
  aliases: Readonly<Record<string, string>>,
  where: string,
  isAbsent: IsAbsent,
  param: string,
): void {
  for (const [camel, snake] of Object.entries(aliases)) {
    const a = input[camel];
    const b = input[snake];
    if (!isAbsent(snake, a) && !isAbsent(snake, b) && !sameAliasValue(a, b)) {
      throw argumentError(
        `${where}: ${camel} and ${snake} differ; send one of them.`,
        "conflicting_input",
        param,
      );
    }
  }
}

/**
 * Citation pairs as the API names their fields. A pair's own enumerable keys
 * are read (the ones it is serialized with). Pairs with no camelCase key
 * go as given (the same array when none has one), so a 2.x call sends the
 * same bytes; a pair with one is copied with the key renamed in place.
 */
function pairsToWire(pairs: unknown): unknown {
  if (!Array.isArray(pairs)) return pairs;
  let changed = false;
  const out = pairs.map((pair: unknown, i) => {
    if (pair === null || typeof pair !== "object" || Array.isArray(pair)) return pair;
    const fields = pair as Record<string, unknown>;
    checkAliases(
      fields,
      CITATION_PAIR_ALIASES,
      `citecheck() pairs[${i}]`,
      undefinedIsAbsent,
      `pairs[${i}]`,
    );
    const wire = toWireNames(fields, CITATION_PAIR_ALIASES);
    if (wire !== fields) changed = true;
    return wire;
  });
  return changed ? out : pairs;
}

/**
 * A batch item's value for an alias pair: the snake_case one when given, else
 * the camelCase one, else whatever (absent) value the snake_case name holds.
 */
function batchItemValue(input: Record<string, unknown>, camel: string, snake: string): unknown {
  if (!batchItemAbsent(snake, input[snake])) return input[snake];
  if (!batchItemAbsent(snake, input[camel])) return input[camel];
  return input[snake];
}

/**
 * The object with each camelCase alias renamed to its wire name, at the
 * same place in the caller's key order. An object with no alias key is
 * returned as it is (the same object), so a 2.x input sends the same bytes.
 * The input is never changed.
 */
function toWireNames(
  input: Record<string, unknown>,
  aliases: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const keys = Object.keys(input);
  if (!keys.some((k) => Object.hasOwn(aliases, k))) return input;
  const snakes = new Set(Object.values(aliases));
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const value = input[k];
    const camel = Object.hasOwn(aliases, k);
    // An unset spelling of an aliased field is absent: the other one places it.
    if (value === undefined && (camel || snakes.has(k))) continue;
    const name = camel ? aliases[k]! : k;
    // Both spellings given (equal, checked before): the first one places it.
    if (Object.hasOwn(out, name)) continue;
    out[name] = value;
  }
  return out;
}

/** The body of an error response as JSON, read off a `clone()`; `null` when it is not JSON. */
async function bodyJson(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

/**
 * The server's machine-readable `code` from the response body, or `""`.
 *
 * Reads it exactly the way `mapResponseToError` does — string-typed only, so
 * a malformed `code: 42` reads as `""` rather than `"42"` and nothing
 * branches on a value the server never meant as a code.
 *
 * Reads off a `clone()` for the same reason `statedRetryAfterSeconds` does:
 * the original body is consumed once by `response.text()` on the throw path,
 * and a `Response` body can only be read once.
 */
async function bodyErrorCode(response: Response): Promise<string> {
  try {
    const body: unknown = await response.clone().json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return "";
    const code = (body as Record<string, unknown>)["code"];
    return typeof code === "string" ? code : "";
  } catch {
    return "";
  }
}

/**
 * Whether a stated wait past the cap should abort instead of back off.
 *
 * True for 429 (always) and for a 503 the server typed as its own
 * shed/exhaustion response. An untyped 503 — the ordinary proxy / maintenance
 * shape — is deliberately false: it keeps the ladder.
 */
/** Seconds to wait before the next review poll: the body's hint, floored. */
function reviewPollMs(review: { poll_after_seconds?: unknown } | null): number {
  const hint = review?.poll_after_seconds;
  const seconds =
    typeof hint === "number" && Number.isFinite(hint)
      ? Math.max(hint, REVIEW_POLL_FLOOR_S)
      : REVIEW_POLL_FLOOR_S;
  return seconds * 1000;
}

async function abortsOnLongStatedWait(response: Response): Promise<boolean> {
  if (response.status === 429) return true;
  if (response.status !== 503) return false;
  return UPSTREAM_503_CODES.includes(await bodyErrorCode(response));
}

function pollSleepMs(idx: number, remainingMs: number): number {
  const base = POLL_BACKOFF_MS[Math.min(idx, POLL_BACKOFF_MS.length - 1)] ?? POLL_BACKOFF_CAP_MS;
  return Math.min(base, POLL_BACKOFF_CAP_MS, Math.max(0, remainingMs));
}

/**
 * The server's suggested wait before the next poll, in ms, or `undefined`.
 *
 * Distinct from the `Retry-After` handling in the error-retry ladder, which
 * means "you errored, back off". This one means "you are fine, look again
 * shortly" and rides in the body — `Retry-After` on a 200 is off-spec enough
 * that a proxy may drop it, and a header never appears in the OpenAPI schema.
 *
 * Out-of-range values fall back to the local ladder: the floor stops a bad
 * value turning the loop hot, the ceiling stops it stalling a wait well
 * inside its own timeout.
 */
function pollHintMs(progress: Progress | undefined): number | undefined {
  const value = progress?.poll_after_seconds;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < POLL_HINT_MIN_S || value > POLL_HINT_MAX_S) return undefined;
  return value * 1000;
}

class VerificationsNamespace {
  constructor(private readonly client: Lenz) {}

  /**
   * One page of the account's verifications, newest first. `pageSize` (a
   * whole number from 1 to 100) is sent as `page_size` only when given; the
   * server's default is 20, and the size it used comes back as `page_size`.
   */
  async list(
    input: { page?: number; pageSize?: number } & RequestOptions = {},
  ): Promise<Result<VerificationList>> {
    requireObject(input, "verifications.list", "input");
    const { page = 1, pageSize, ...options } = input;
    checkPageSize(pageSize, "verifications.list");
    const call = resolveCall(this.client, options, "verifications.list");
    const body = await this.client.request<VerificationList>({
      method: "GET",
      path: "/verifications",
      query: { page, page_size: pageSize },
      ...transportOf(call),
    });
    return asResult(aliased(this.client, (b) => normalizeVerificationList(b, true), body));
  }

  /**
   * Every verification of the account, newest first, across pages:
   *
   * ```ts
   * for await (const v of client.verifications.listAll()) console.log(v.verification_id);
   * ```
   *
   * One `list` request per page, made when the previous page has been read;
   * starts at `page` (default 1; a page below 1 throws when called) and stops
   * on a short or empty page, or one that reaches `total`. `pageSize` (1-100,
   * checked when called) is asked of every page; without it the server's
   * default applies.
   *
   * The request options apply to every page request; they are checked when
   * `listAll` is called. A `signal` also stops the items of a page already
   * read: once it fires, the next item throws `LenzAbortError`.
   */
  listAll({
    page,
    pageSize,
    ...options
  }: {
    page?: number;
    pageSize?: number;
  } & RequestOptions = {}): AsyncIterable<VerificationListItem> {
    const first = startPage(page);
    checkPageSize(pageSize, "verifications.listAll");
    const call = resolveCall(this.client, options, "verifications.listAll", "request", false);
    // Every page uses the options as they were when listAll was called.
    return walkPages((p) => this.list({ ...call.own, page: p, pageSize }), first, call.signals);
  }

  /**
   * Fetch a single verification. Accepts anon callers — any non-hidden
   * public claim resolves without an API key.
   *
   * With a key, also accepts the `taskId` that `verify` returned: a completed
   * run resolves to its verification. A run with no result yet throws
   * {@link LenzVerificationNotReadyError} while it is running or waiting for
   * input, and {@link LenzPipelineError} when it failed. To wait for a run,
   * use `client.wait(taskId)`.
   *
   * Throws {@link LenzGoneError} (HTTP 410) when the account's retention period has removed the verification.
   */
  async get(verificationId: string, options?: RequestOptions): Promise<Result<Verification>> {
    const id = requirePathId("verifications.get", "verification_id", verificationId);
    const call = resolveCall(this.client, options, "verifications.get");
    const body = await this.client.request<Verification>({
      method: "GET",
      path: `/verifications/${id}`,
      authRequired: false,
      authOptional: true, // send the key if we have one → owner sees private rows
      ...transportOf(call),
    });
    return asResult(aliased(this.client, (b) => normalizeVerification(b, true), body));
  }

  /**
   * Download the warranty certificate for a covered verification.
   *
   * Resolved by (verification, ACCOUNT), not by verification alone: one
   * cached analysis can have several holders, each with their own certificate
   * and their own cap, so this returns YOUR certificate over this analysis
   * and never another customer's.
   *
   * Rejects with {@link LenzNotFoundError} (404) when this verification carries no
   * certificate for your account — which is also what an uncovered verdict
   * returns, so check `verification.coverage?.status` first rather than using
   * a 404 here to mean "not covered".
   *
   * The document is byte-identical to the public
   * `/certificate/<certificate_id>.json`, so it verifies with the published
   * open-source checker without involving Lenz. A withdrawn certificate is
   * still served — it is the record of what was warranted.
   */
  async getCertificate(
    verificationId: string,
    options?: RequestOptions,
  ): Promise<Result<Certificate>> {
    const id = requirePathId("verifications.getCertificate", "verification_id", verificationId);
    const call = resolveCall(this.client, options, "verifications.getCertificate");
    return asResult(
      await this.client.request<Certificate>({
        method: "GET",
        path: `/verifications/${id}/certificate`,
        ...transportOf(call),
      }),
    );
  }

  async delete(verificationId: string, options?: RequestOptions): Promise<boolean> {
    const id = requirePathId("verifications.delete", "verification_id", verificationId);
    const call = resolveCall(this.client, options, "verifications.delete");
    try {
      await this.client.request<unknown>({
        method: "DELETE",
        path: `/verifications/${id}`,
        ...transportOf(call),
      });
      return true;
    } catch (exc) {
      // Idempotent DELETE: 404 after retry means the row was already gone. A
      // 404 that names another API version is thrown, not read as this one's.
      if (
        exc instanceof LenzError &&
        exc.statusCode === 404 &&
        (!exc.servedVersion || exc.servedVersion === API_VERSION)
      ) {
        return true;
      }
      throw exc;
    }
  }
}

/**
 * A batch's `claims`: a list of objects, refused before anything is sent
 * otherwise (`invalid_argument`, `param` `"claims"` or `"claims[i]"`). An
 * item's text is not checked here: the API answers a blank one.
 */
function checkBatchItems(input: { claims?: unknown }): void {
  const claims = input.claims;
  if (!Array.isArray(claims)) {
    throw argumentError("verifyBatch(): claims must be a list.", "invalid_argument", "claims");
  }
  claims.forEach((item: unknown, i) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw argumentError(
        `verifyBatch(): claims[${i}] must be an object.`,
        "invalid_argument",
        `claims[${i}]`,
      );
    }
  });
}

/**
 * A review's draft: text with something besides whitespace in it, refused
 * before anything is sent otherwise (`blank_input`, `param` `"text"`), as
 * on the Python SDK.
 */
function reviewText(input: { text?: unknown }): void {
  if (!hasText(input.text)) {
    throw blankInput(
      input.text === undefined ? BLANK_SENTENCES.absent("text") : BLANK_SENTENCES.review,
      "blank_input",
      "Pass the draft (or one public http(s) URL) as `text`.",
      "text",
    );
  }
}

/**
 * The body of `POST /citecheck`, after the input's own checks: exactly one of
 * `text` and `pairs`, and `maxCitations` only with `text`.
 */
function citecheckBody(input: CitecheckInput): Record<string, unknown> {
  // Blank by the API's rule (`hasText`), as everywhere else.
  const withText = hasText(input.text);
  if (withText === (input.pairs !== undefined)) {
    // Both given conflict; neither is an input left blank.
    throw withText
      ? argumentError(
          "citecheck() needs exactly one of text and pairs.",
          "conflicting_input",
          "text",
        )
      : blankInput(
          BLANK_SENTENCES.citecheck,
          "blank_input",
          "Pass the draft as `text`, or the statements and their sources as `pairs`.",
          "text",
        );
  }
  if (input.pairs !== undefined && input.maxCitations !== undefined) {
    throw argumentError(
      "maxCitations goes with text: every pair is checked.",
      "conflicting_input",
      "maxCitations",
    );
  }
  const body: Record<string, unknown> = withText
    ? { text: input.text }
    : { pairs: pairsToWire(input.pairs) };
  if (input.maxCitations !== undefined) body.max_citations = input.maxCitations;
  if (input.language) body.language = input.language;
  if (input.webhookUrl !== undefined && input.webhookUrl !== null)
    body.webhook_url = input.webhookUrl;
  const suppliedSources = resolveSuppliedSources(
    input as unknown as Record<string, unknown>,
    "citecheck()",
  );
  if (suppliedSources !== undefined) {
    body.supplied_sources = suppliedSources;
  }
  return body;
}

/**
 * The body of `POST /check`, after normalizing `items` / `statements` / `statement`
 * and camelCase aliases.
 */
function checkBody(input: CheckOptions): Record<string, unknown> {
  const inputRecord = input as unknown as Record<string, unknown>;
  const verifier = input.verifier ?? "fact";
  if (verifier === "visual" || verifier === "reference") {
    throw argumentError(
      `check(): verifier "${verifier}" is not supported on /check.`,
      "invalid_argument",
      "verifier",
    );
  }

  checkAliases(
    inputRecord,
    CHECK_REVIEW_ID_ALIASES,
    "check()",
    nullOrUndefinedIsAbsent,
    "reviewId",
  );
  const rawReviewId = inputRecord["review_id"] ?? inputRecord["reviewId"];
  let reviewId: string | undefined;
  if (rawReviewId !== undefined && rawReviewId !== null) {
    if (typeof rawReviewId !== "string") {
      throw argumentError(
        "check(): reviewId must be a non-empty string (1 to 64 characters).",
        "invalid_argument",
        "reviewId",
      );
    }
    const trimmed = rawReviewId.trim();
    if (trimmed.length === 0 || trimmed.length > 64) {
      throw argumentError(
        "check(): reviewId must be a non-empty string (1 to 64 characters).",
        "invalid_argument",
        "reviewId",
      );
    }
    reviewId = trimmed;
  }

  const hasItems = input.items !== undefined;
  const hasStatements = input.statements !== undefined;
  const hasStatement = input.statement !== undefined;
  const count = Number(hasItems) + Number(hasStatements) + Number(hasStatement);
  if (count > 1) {
    throw argumentError(
      "check() takes one of items, statements, or statement.",
      "conflicting_input",
      hasItems ? "items" : "statements",
    );
  }

  const rawItems: CheckItemInput[] | undefined = hasItems
    ? input.items
    : hasStatements
      ? input.statements
      : hasStatement
        ? [input.statement!]
        : undefined;
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw blankInput(
      rawItems === undefined ? BLANK_SENTENCES.absent("items") : "items is required.",
      rawItems === undefined ? "blank_input" : "empty_list",
      "Pass the statements to check as `items` or `statements`.",
      hasStatements ? "statements" : "items",
    );
  }

  const items = rawItems.map((item, i) => {
    if (typeof item === "string") {
      if (!hasText(item)) {
        throw blankInput(
          `items[${i}] is blank.`,
          "blank_input",
          "Each statement must be non-empty.",
          `items[${i}]`,
        );
      }
      return { statement: item };
    }
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw argumentError(
        `check(): items[${i}] must be a string or an object.`,
        "invalid_argument",
        `items[${i}]`,
      );
    }
    const fields = item as Record<string, unknown>;
    if (fields["verifier"] === "visual" || fields["verifier"] === "reference") {
      throw argumentError(
        `check(): items[${i}] has verifier "${fields["verifier"]}", which is not supported on /check.`,
        "invalid_argument",
        `items[${i}]`,
      );
    }
    if (fields["status"] !== undefined) {
      throw argumentError(
        `check(): items[${i}] looks like a Finding object (has "status"). Pass { reviewIndex: finding.review_index } with reviewId or { statement: finding.statement } instead.`,
        "invalid_argument",
        `items[${i}]`,
      );
    }
    if (
      typeof fields["verifier"] === "string" &&
      fields["review_index"] === undefined &&
      fields["reviewIndex"] === undefined &&
      (fields["verifier"] === "math" ||
        fields["verifier"] === "logic" ||
        typeof fields["index"] !== "number")
    ) {
      throw argumentError(
        `check(): items[${i}] is an UncheckedItem without a checkable numeric index (verifier "${fields["verifier"]}"). Use client.continueReview(reviewId, { itemIds }) instead.`,
        "invalid_argument",
        `items[${i}]`,
      );
    }
    const isUncheckedItem =
      (fields["verifier"] === "fact" || fields["verifier"] === "citation") &&
      typeof fields["index"] === "number" &&
      fields["review_index"] === undefined &&
      fields["reviewIndex"] === undefined;
    if (isUncheckedItem) {
      const reviewIdx = fields["index"] as number;
      if (!Number.isInteger(reviewIdx) || reviewIdx < 0) {
        throw argumentError(
          `check(): items[${i}].reviewIndex must be a non-negative integer.`,
          "invalid_argument",
          `items[${i}].reviewIndex`,
        );
      }
      if (reviewId === undefined) {
        throw argumentError(
          `check(): items[${i}].reviewIndex requires reviewId.`,
          "conflicting_input",
          `items[${i}].reviewIndex`,
        );
      }
      const wire: Record<string, unknown> = { review_index: reviewIdx };
      if (typeof fields["statement"] === "string" && fields["statement"].length > 0) {
        wire["statement"] = fields["statement"];
      }
      if (typeof fields["citation"] === "string" && fields["citation"].length > 0) {
        wire["citation"] = fields["citation"];
      }
      return wire;
    }
    checkAliases(
      fields,
      CITATION_PAIR_ALIASES,
      `check() items[${i}]`,
      undefinedIsAbsent,
      `items[${i}]`,
    );
    checkAliases(
      fields,
      CHECK_REVIEW_INDEX_ALIASES,
      `check() items[${i}]`,
      nullOrUndefinedIsAbsent,
      `items[${i}].reviewIndex`,
    );
    const wire = { ...toWireNames(fields, CITATION_PAIR_ALIASES) };
    delete wire["reviewIndex"];
    delete wire["review_index"];
    const reviewIdx = fields["review_index"] ?? fields["reviewIndex"];
    const hasReviewIdx = reviewIdx !== undefined && reviewIdx !== null;
    if (hasReviewIdx) {
      if (typeof reviewIdx !== "number" || !Number.isInteger(reviewIdx) || reviewIdx < 0) {
        throw argumentError(
          `check(): items[${i}].reviewIndex must be a non-negative integer.`,
          "invalid_argument",
          `items[${i}].reviewIndex`,
        );
      }
      if (reviewId === undefined) {
        throw argumentError(
          `check(): items[${i}].reviewIndex requires reviewId.`,
          "conflicting_input",
          `items[${i}].reviewIndex`,
        );
      }
      wire["review_index"] = reviewIdx;
    }
    if (!hasReviewIdx && !hasText(fields["statement"])) {
      throw blankInput(
        `items[${i}] is blank.`,
        "blank_input",
        "Each item must have a non-empty `statement`.",
        `items[${i}]`,
      );
    }
    if (reviewId !== undefined) {
      if (fields["context"] !== undefined && fields["context"] !== null) {
        throw argumentError(
          "When reviewId is set, context, excludeSources, suppliedSources, and positions are inherited from the review.",
          "conflicting_input",
          `items[${i}].context`,
        );
      }
      if (fields["positions"] !== undefined && fields["positions"] !== null) {
        throw argumentError(
          "When reviewId is set, context, excludeSources, suppliedSources, and positions are inherited from the review.",
          "conflicting_input",
          `items[${i}].positions`,
        );
      }
    }
    delete wire["positions"];
    return wire;
  });

  const body: Record<string, unknown> = { verifier, items };
  if (reviewId !== undefined) body.review_id = reviewId;
  const rawInput = input as unknown as Record<string, unknown>;
  checkAliases(
    rawInput,
    { suggestEdits: "suggest_edits" },
    "check()",
    nullOrUndefinedIsAbsent,
    "suggestEdits",
  );
  checkAliases(
    rawInput,
    { suggestRewrite: "suggest_rewrite" },
    "check()",
    nullOrUndefinedIsAbsent,
    "suggestRewrite",
  );
  const rawSuggestEdits =
    input.suggestEdits !== undefined && input.suggestEdits !== null
      ? input.suggestEdits
      : input.suggest_edits;
  const suggestEdits = rawSuggestEdits === null ? undefined : rawSuggestEdits;
  const rawSuggestRewrite =
    input.suggestRewrite !== undefined && input.suggestRewrite !== null
      ? input.suggestRewrite
      : input.suggest_rewrite;
  const suggestRewrite = rawSuggestRewrite === null ? undefined : rawSuggestRewrite;
  if (suggestEdits !== undefined && typeof suggestEdits !== "boolean") {
    throw argumentError(
      `check(): suggestEdits must be a boolean (got ${shown(suggestEdits)}).`,
      "invalid_argument",
      "suggestEdits",
    );
  }
  if (suggestRewrite !== undefined && typeof suggestRewrite !== "boolean") {
    throw argumentError(
      `check(): suggestRewrite must be a boolean (got ${shown(suggestRewrite)}).`,
      "invalid_argument",
      "suggestRewrite",
    );
  }
  if (
    suggestEdits !== undefined &&
    suggestRewrite !== undefined &&
    suggestEdits !== suggestRewrite
  ) {
    throw argumentError(
      "check(): suggestEdits and suggestRewrite disagree; pass suggestEdits only.",
      "conflicting_input",
      "suggestEdits",
    );
  }
  const effectiveSuggestEdits = suggestEdits !== undefined ? suggestEdits : suggestRewrite;
  if (effectiveSuggestEdits !== undefined) body.suggest_edits = effectiveSuggestEdits;
  if (input.context !== undefined) {
    if (reviewId !== undefined) {
      throw argumentError(
        "When reviewId is set, context, excludeSources, suppliedSources, and positions are inherited from the review.",
        "conflicting_input",
        "context",
      );
    }
    body.context = input.context;
  }
  if (input.language) body.language = input.language;
  if (input.visibility) body.visibility = input.visibility;
  const webhookUrl = input.webhookUrl !== undefined ? input.webhookUrl : input.webhook_url;
  if (webhookUrl !== undefined && webhookUrl !== null) body.webhook_url = webhookUrl;
  if (input.wait !== undefined) body.wait = input.wait;
  const suppliedSources = resolveSuppliedSources(
    input as unknown as Record<string, unknown>,
    "check()",
  );
  if (suppliedSources !== undefined) {
    if (reviewId !== undefined) {
      throw argumentError(
        "When reviewId is set, context, excludeSources, suppliedSources, and positions are inherited from the review.",
        "conflicting_input",
        "suppliedSources",
      );
    }
    body.supplied_sources = suppliedSources;
  }
  const excludeSources = resolveExcludeSources(
    input as unknown as Record<string, unknown>,
    "check()",
  );
  if (excludeSources !== undefined) {
    if (reviewId !== undefined) {
      throw argumentError(
        "When reviewId is set, context, excludeSources, suppliedSources, and positions are inherited from the review.",
        "conflicting_input",
        "excludeSources",
      );
    }
    body.exclude_sources = excludeSources;
  }
  return body;
}

/** The statuses a verification task ends with. */
const ENDED_TASK_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "needs_input",
  "failed",
  "cancelled",
]);

/**
 * The set a nested `wait` records ended tasks in, keyed on the options object
 * `verifyAndWait` hands it: the outer wait owns the cancel, so it must know
 * what the inner one saw end. An override of `wait` given other options just
 * shares nothing (the cancel is then sent, and logged if the run had ended).
 */
const NESTED_WAIT_ENDED = new WeakMap<object, Set<string>>();

/** The kinds of run `cancelOnAbort` cancels, and the noun its log lines use. */
type AbortCancelKind = "task" | "review" | "citecheck" | "check";

/** The budget of `cancelOnAbort`'s cancels ran out before one answered. */
class CancelBudgetSpent extends Error {}

/**
 * Why a `cancelOnAbort` cancel failed, for a log line: a status and an error
 * code, or the error's class. Never a message or a body (which could quote
 * what was submitted).
 */
function cancelFailure(exc: unknown): string {
  if (
    exc instanceof CancelBudgetSpent ||
    exc instanceof LenzAbortError ||
    exc instanceof LenzRequestTimeoutError
  ) {
    return `no answer within ${ABORT_CANCEL_BUDGET} ms`;
  }
  if (exc instanceof LenzError && exc.statusCode) {
    return `HTTP ${exc.statusCode}${exc.code ? ` ${exc.code}` : ""}`;
  }
  return exc instanceof Error ? exc.name : "an error";
}

export class Lenz {
  private apiKey: string;
  private baseUrl: string;
  private timeoutMs: number;
  private maxRetries: number;
  private fetchImpl: typeof fetch;
  private logger: LenzLogger | undefined;
  /** Whether results carry the 2.x names (see {@link LenzOptions.legacyAliases}). */
  private legacyAliases: boolean;
  /**
   * A `withOptions` copy's own `timeoutMs`, used as given by `assess` /
   * `extract` (the client's own is raised to their floor).
   */
  private copyTimeoutMs: number | undefined;

  readonly verifications: VerificationsNamespace;

  constructor(opts: LenzOptions = {}) {
    requireObject(opts, "new Lenz()", "options");
    // One rule for every per-request timeout and retry count, checked first.
    checkTimeoutMs(opts.timeoutMs, "new Lenz()", true);
    checkMaxRetries(opts.maxRetries, "new Lenz()", true);
    // Only an omitted key (undefined, or null from JS) reads LENZ_API_KEY: an explicit "" stays "" (no
    // key), and a key of only whitespace counts as no key, whichever source
    // it came from, so the call fails with the SDK's own "API key required"
    // rather than sending an empty bearer the server rejects.
    const key = opts.apiKey ?? envVar("LENZ_API_KEY");
    this.apiKey = usableKey(key, "new Lenz()");
    if (opts.legacyAliases !== undefined && typeof opts.legacyAliases !== "boolean") {
      throw argumentError(
        `new Lenz(): legacyAliases must be true or false (got ${shown(opts.legacyAliases)}).`,
        "invalid_option",
        "legacyAliases",
      );
    }
    this.legacyAliases = opts.legacyAliases ?? true;
    this.copyTimeoutMs = undefined;
    this.baseUrl = (opts.baseUrl ?? envVar("LENZ_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.logger = opts.logger;

    this.verifications = new VerificationsNamespace(this);
  }

  /**
   * A copy of this client with request options that apply to every call made
   * through it: a cheap object that shares the `fetch`, key, base URL and
   * logger. `timeoutMs` and `maxRetries` replace the client's (the copy's
   * `timeoutMs` is also the attempt timeout of a wait's polls, which a wait's
   * own `timeoutMs`, its budget, does not set); `headers` merge over the
   * client's copy headers; a `signal` is added to any the client already has.
   * A call's own options win over the copy's, field by field.
   *
   * A copy with a `signal` is dead once it fires: every later call on it
   * throws `LenzAbortError`. Make one per request
   * (`client.withOptions({ signal: request.signal })`), and cancel server-side
   * work through the client you made it from.
   *
   * `apiKey` gives the copy its own key (or OAuth token) on the same
   * transport, for a server that calls Lenz for several accounts:
   * `client.withOptions({ apiKey: tenantKey })`. Only an absent `apiKey`
   * keeps the client's key; given as `undefined`, `null`, empty or
   * whitespace, the copy has no key. A copy never reads `LENZ_API_KEY`.
   * An option name it does not take throws.
   */
  withOptions(opts: ClientCopyOptions): this {
    const o = checkOptions(opts, "withOptions()", "request");
    const given = (opts ?? {}) as Record<string, unknown>;
    if ("legacyAliases" in given) {
      throw argumentError(
        "withOptions(): legacyAliases is set when the client is made " +
          "(new Lenz({ legacyAliases })); a copy keeps the client's.",
        "invalid_option",
        "legacyAliases",
      );
    }
    for (const name of Object.keys(given)) {
      if (!COPY_OPTION_NAMES.has(name)) {
        throw argumentError(
          `withOptions(): unknown option ${JSON.stringify(name)} ` +
            `(it takes ${[...COPY_OPTION_NAMES].join(", ")}).`,
          "invalid_option",
          name,
        );
      }
    }
    // Only an absent `apiKey` keeps the client's key: one given as
    // undefined, null, "" or whitespace (a tenant with no key) means none.
    const hasKey = "apiKey" in given;
    const apiKey = given["apiKey"];
    if (apiKey !== undefined && apiKey !== null && typeof apiKey !== "string") {
      throw argumentError(
        `withOptions(): apiKey must be a string (got ${typeof apiKey}).`,
        "invalid_option",
        "apiKey",
      );
    }
    const copyKey = hasKey ? usableKey(apiKey, "withOptions()") : undefined;
    const base = COPY_OPTIONS.get(this);
    const copy = Object.assign(Object.create(Object.getPrototypeOf(this) as object) as this, this);
    if (copyKey !== undefined) copy.apiKey = copyKey;
    if (o.timeoutMs !== undefined) {
      copy.timeoutMs = o.timeoutMs;
      // Given on a copy, so used as given: never raised to a method's floor.
      copy.copyTimeoutMs = o.timeoutMs;
    }
    if (o.maxRetries !== undefined) copy.maxRetries = o.maxRetries;
    COPY_OPTIONS.set(copy, {
      signals: o.signal
        ? [...(base?.signals ?? NO_SIGNALS), o.signal]
        : (base?.signals ?? NO_SIGNALS),
      headers: mergeHeaders(base?.headers ?? NO_HEADERS, o.headers),
    });
    // Each namespace is copied from the one it replaces (its class and any
    // method set on it kept) and bound to the copy.
    const namespaces = copy as unknown as Record<"verifications", object>;
    for (const name of ["verifications"] as const) {
      const from = namespaces[name];
      namespaces[name] = Object.assign(
        Object.create(Object.getPrototypeOf(from) as object) as object,
        from,
        { client: copy },
      );
    }
    return copy;
  }

  // ── Marquee verbs ──

  async verify(input: VerifyInput, options?: RequestOptions): Promise<Result<TaskAccepted>> {
    requireObject(input, "verify()", "input");
    verifyText(input);
    const call = resolveCall(this, options, "verify()");
    return asResult(await this.submit(input, await callIdempotencyKey(input), transportOf(call)));
  }

  async verifyBatch(input: VerifyBatchInput, options?: RequestOptions): Promise<BatchAccepted> {
    requireObject(input, "verifyBatch()", "input");
    checkBatchItems(input);
    const call = resolveCall(this, options, "verifyBatch()");
    return this._verifyBatch(input, await callIdempotencyKey(input), call);
  }

  private async _verifyBatch(
    input: VerifyBatchInput,
    idempotencyKey: string | undefined,
    call: Call,
  ): Promise<BatchAccepted> {
    const body: Record<string, unknown> = {
      // Per-item shape passes through verbatim — `VerifyBatchItem` allows
      // any subset including a per-item `language` override.
      claims: input.claims.map((c, i) => {
        // `sourceUrl` / `webhookUrl` are the camelCase names of `source_url` /
        // `webhook_url`; the body is built in a fixed key order either way.
        const fields = c as Record<string, unknown>;
        checkAliases(
          fields,
          BATCH_ITEM_ALIASES,
          `verifyBatch() claims[${i}]`,
          batchItemAbsent,
          `claims[${i}]`,
        );
        const sourceUrl = batchItemValue(fields, "sourceUrl", "source_url");
        const webhookUrl = batchItemValue(fields, "webhookUrl", "webhook_url");
        const suppliedSources = resolveSuppliedSources(
          fields,
          `verifyBatch() claims[${i}]`,
          `claims[${i}]`,
          `claims[${i}].suppliedSources`,
        );
        const item: Record<string, unknown> = { text: c.claim || c.text };
        // Omitted when unset or empty, as on `verify`.
        if (sourceUrl) item.source_url = sourceUrl;
        // Omitted when unset: an omitted webhook_url means the key's default
        // URL. An empty string is never sent in its place.
        if (sendsWebhookUrl(webhookUrl)) item.webhook_url = webhookUrl;
        if (c.language) item.language = c.language;
        if (c.visibility) item.visibility = c.visibility;
        if (c.depth) item.depth = c.depth;
        if (suppliedSources !== undefined) {
          item.supplied_sources = suppliedSources;
        }
        return item;
      }),
    };
    // Batch-wide defaults — per-item values (in the claims map above) override
    // server-side when set.
    if (sendsWebhookUrl(input.webhookUrl)) body["webhook_url"] = input.webhookUrl;
    if (input.language) body["language"] = input.language;
    if (input.visibility) body["visibility"] = input.visibility;
    if (input.depth) body["depth"] = input.depth;
    const batchSuppliedSources = resolveSuppliedSources(
      input as unknown as Record<string, unknown>,
      "verifyBatch()",
    );
    if (batchSuppliedSources !== undefined) {
      body["supplied_sources"] = batchSuppliedSources;
    }
    // One key per call, reused across its own retries, so a retried batch
    // does not start (and charge for) its claims twice.
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const accepted = await this.request<BatchAccepted>({
      method: "POST",
      path: "/verify/batch",
      json: body,
      headers,
      ...transportOf(call),
    });
    return aliased(this, normalizeBatchAccepted, accepted);
  }

  /**
   * Pull checkable factual statements (`statements[]`) for `check` out of any text, or out of a public web page,
   * Google Doc, direct PDF URL (.pdf and arxiv.org/pdf/<id>), YouTube video, direct image (.png, .jpg, .webp), or direct audio (.mp3, .m4a, .wav, .ogg, .webm) given its URL. To check a whole document across all verifiers, use {@link Lenz.review}. Sync; costs 1 check per uncached call returning at least one statement (0 checks when nothing is found or served from cache), capped at 1,000 calls/account/day (shared across your API keys).
   *
   * Pass `context` (1 to 1,500 characters after trimming) to give brief
   * surrounding text for disambiguation only (resolving pronouns, omitted
   * subjects, or scope in an excerpt; claims are never extracted from it).
   * Not supported when `text` is a URL or on `extractFile`.
   *
   * Pass `focus` to narrow the result to the statements you care about, e.g.
   * `"market size and competitors"`. A focus can only SELECT from the statements
   * the extractor found — see {@link ExtractInput.focus}.
   *
   * Pass `locate: true` to keep only the statements traced back to the text,
   * with where the text makes each one in `statements[i].positions` (code-point offsets —
   * see {@link Position}).
   *
   * `status` is `"ready"`, `"not_a_claim"` (`"no_checkable_claim"` with `legacyAliases: false`),
   * or `"no_match"` (statements were found, none fell within `focus`).
   *
   * Statements are written in English unless you pass `language`: any of the 39
   * supported codes such as `"de"`, or `"auto"` to write them in the language of the text (of the
   * fetched page when `text` is a single URL). The result's `language` is the
   * code they were written in; pass it on to `check` to keep a chain in one language.
   *
   * When `text` is one URL and the page behind it cannot be read, the call
   * throws a {@link LenzValidationError} (HTTP 422) with `code`
   * `"page_unreadable"` and `fix` `"Paste the page's text instead."`; it is
   * not retried. Work that failed on our side is a 502 with `code`
   * `"internal"`.
   */
  async extract(input: ExtractInput, options?: RequestOptions): Promise<Result<ExtractedClaims>> {
    requireObject(input, "extract()", "input");
    checkTimeoutMs(input.timeoutMs, "extract() input", true);
    const call = resolveCall(this, options, "extract()");
    const body: Record<string, unknown> = { text: input.text };
    const context = resolveReviewContext(input, "extract()");
    if (context !== undefined) {
      body.context = context;
    }
    if (input.language) body.language = input.language;
    // No client-side length check on `focus`: the server's 422 is the
    // contract, and a cap duplicated here would drift from it.
    if (input.focus) body.focus = input.focus;
    // Unlike `focus`, an explicit `false` is sent too; only an omitted value
    // is left out, so the server's default governs it.
    if (input.locate !== undefined) body.locate = input.locate;
    // One key per call, reused across its own retries: a retry after a client
    // timeout replays the first extraction instead of starting it over.
    const idempotencyKey = await callIdempotencyKey(input);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const out = await this.request<ExtractedClaims>({
      method: "POST",
      path: "/extract",
      json: body,
      headers,
      ...transportOf(call),
      // The floor applies to the client's own timeout only: it never shortens
      // a client configured with a longer one, and a value given for the call
      // (in the options, or the deprecated input field) or on a `withOptions`
      // copy is used as given.
      timeoutMs:
        call.timeoutMs ??
        input.timeoutMs ??
        this.copyTimeoutMs ??
        Math.max(this.timeoutMs, EXTRACT_TIMEOUT_MS),
    });
    return asResult(aliased(this, (b) => normalizeExtract(b, input.locate), out));
  }

  /**
   * Pull checkable factual statements (`statements[]`) for `check` out of a Word (.docx), PDF (.pdf),
   * image (.png, .jpg, .webp), or audio (.mp3, .m4a, .wav, .ogg, .webm) file (up to 10 MB). To check a whole document across all verifiers, use {@link Lenz.reviewFile}. Sync; costs 1 check per uncached call returning at least one statement (0 checks when nothing is found or served from cache), capped at 1,000 calls/account/day (20 file uploads/hour).
   *
   * Pass `focus` to narrow the result to the statements you care about, e.g.
   * `"market size and competitors"`. A focus can only SELECT from the statements
   * the extractor found — see {@link ExtractFileOptions.focus}.
   *
   * Pass `locate: true` to keep only the statements traced back to the document,
   * with where the document makes each one in `statements[i].positions` (`positions[i].text`
   * carries the passage; `start` and `end` are `null`).
   */
  async extractFile(
    file: Blob | ArrayBuffer | Uint8Array,
    options: ExtractFileOptions = {},
  ): Promise<Result<ExtractedClaims>> {
    requireObject(options, "extractFile()", "options");
    const call = resolveCall(this, options, "extractFile()");
    const { uploadBlob, filename, isPdf } = resolveUpload(file, options.filename, "extractFile()");
    checkPdfPageRange(options.startPage, options.endPage, isPdf, "extractFile()");

    const form = new FormData();
    form.append("file", uploadBlob, filename);
    if (options.language) {
      form.append("language", options.language);
    }
    if (options.focus) {
      form.append("focus", options.focus);
    }
    if (typeof options.locate === "boolean") {
      form.append("locate", options.locate ? "true" : "false");
    }
    if (options.startPage !== undefined) {
      form.append("start_page", String(options.startPage));
    }
    if (options.endPage !== undefined) {
      form.append("end_page", String(options.endPage));
    }

    const idempotencyKey = await callIdempotencyKey(options);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const lowerFn = filename.toLowerCase();
    const isAudio =
      uploadBlob.type.startsWith("audio/") ||
      lowerFn.endsWith(".mp3") ||
      lowerFn.endsWith(".m4a") ||
      lowerFn.endsWith(".wav") ||
      lowerFn.endsWith(".ogg") ||
      lowerFn.endsWith(".webm");
    const extractFloorMs = isAudio ? AUDIO_EXTRACT_TIMEOUT_MS : EXTRACT_TIMEOUT_MS;

    const out = await this.request<ExtractedClaims>({
      method: "POST",
      path: "/extract/file",
      body: form,
      headers,
      ...transportOf(call),
      timeoutMs: call.timeoutMs ?? this.copyTimeoutMs ?? Math.max(this.timeoutMs, extractFloorMs),
    });
    return asResult(aliased(this, (b) => normalizeExtract(b, options.locate), out));
  }

  /**
   * Legacy multi-model consensus triage (`POST /api/v1/assess`; prefer `check` / `checkAndWait` with `verifier: "fact"` for new integrations). Sync. Two forms:
   *
   * - `assess({ claim })` — one text; returns one entry per claim found in
   *   it (up to 20, 1 check each), and the claims past those in
   *   `more_claims`, unchecked (0 checks).
   * - `assess({ claims })` — up to 20 claims in one call; returns
   *   exactly one entry per item, in the order sent. A row with `status === "failed"` has no
   *   verdict, a `failure` saying why (`code`, `hint`) and is not charged; a
   *   compound item is assessed on its main claim and lists the rest in
   *   `more_claims`.
   *
   * The two forms are mutually exclusive — giving `claims` together with a
   * non-empty `claim` / `text` throws `LenzValidationError` before any
   * request is made.
   *
   * Pass `language: "es"` (or any of the 39 supported codes) to receive
   * the claim text in that language. Verdict labels stay English. Pass
   * `language: "auto"` to receive the answer in the language of the
   * submitted text; with a `claims` list, one language is chosen for the
   * whole request (the language most items agree on, else English), so name
   * a code for a list in mixed languages.
   *
   * Pass `suggestRewrite: true` to also get `suggested_rewrite` on each row
   * the check found `"False"` or `"Mostly False"` with high confidence: the
   * claim with its wrong part corrected. No extra check; not itself
   * verified.
   */
  async assess(input: AssessInput, options?: RequestOptions): Promise<Result<AssessResponse>> {
    requireObject(input, "assess()", "input");
    checkTimeoutMs(input.timeoutMs, "assess() input", true);
    // `claim` is the documented name; `text` the alias. Either way the wire
    // key is `text`, which every server version accepts.
    const single = claimText(input);
    const list = input.claims;
    if (list && list.length > 0 && single) {
      const err = argumentError(
        "assess takes one claim (`claim`) or a list (`claims`), not both.",
        "conflicting_input",
        "claims",
      );
      err.cause_ = "`claims` was given together with a non-empty `claim` / `text`.";
      err.fix = "Send a single claim as `claim`, or up to 20 claims as `claims`.";
      err.docUrl = "https://lenz.io/docs/errors";
      throw err;
    }
    if (list && list.length > 0) {
      list.forEach((item: unknown, i) => {
        const fix = "Leave out the blank items: every item of `claims` is one claim to check.";
        if (typeof item !== "string") {
          // The same sentence in both modes and on the Python SDK, with the
          // JavaScript type name (`null` for null).
          const type = item === null ? "null" : typeof item;
          throw blankInput(
            `claims[${i}] must be a string (got ${type}).`,
            "invalid_argument",
            "Every item of `claims` is one claim to check, as a string.",
            `claims[${i}]`,
          );
        }
        if (!hasText(item)) {
          throw blankInput(BLANK_SENTENCES.item(i), "blank_item", fix, `claims[${i}]`);
        }
      });
    } else if (!hasText(single)) {
      throw blankClaim(
        "Pass the claim to check as `claim`, or a list as `claims`.",
        Array.isArray(list) ? "empty_list" : "blank_input",
        !claimGiven(input),
      );
    }
    const call = resolveCall(this, options, "assess()");
    // A random key per invocation, reused across this client's own retries so
    // a 5xx retry is deduped server-side rather than charged twice.
    //
    // Deliberately NOT derived from the claim text: an identical claim sent an
    // hour later is a new question, and a content-derived key would replay the
    // first answer for 24h — including for a claim whose verdict the server
    // would otherwise refresh.
    const idempotencyKey = await callIdempotencyKey(input);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    // The floor applies to the client's own timeout only: it never shortens a
    // client configured with a longer one, and a value given for the call (in
    // the options, or the deprecated input field) or on a `withOptions` copy
    // is used as given.
    const timeoutMs =
      call.timeoutMs ??
      input.timeoutMs ??
      this.copyTimeoutMs ??
      Math.max(this.timeoutMs, ASSESS_TIMEOUT_MS);
    const transport = { ...transportOf(call), timeoutMs };
    const body: Record<string, unknown> =
      list && list.length > 0 ? { claims: list } : { text: single };
    if (input.language) body.language = input.language;
    // Sent only when asked, so a request without the option (and what its
    // idempotency key covers) is exactly what it was before.
    if (input.suggestRewrite) body.suggest_rewrite = true;
    const answer = await this.request<AssessResponse>({
      method: "POST",
      path: "/assess",
      json: body,
      headers,
      ...transport,
    });
    // The key rides an error read from this answer too: it may have charged.
    await withIdempotencyKey(idempotencyKey, async () => checkAssessFailures(this, answer));
    return asResult(aliased(this, normalizeAssess, answer));
  }

  /**
   * Resolve a needs-input interrupt by selecting one or more claims.
   *
   * Each selected claim fans out into its own pipeline; the returned
   * `BatchAccepted` carries one `items` entry (each with its own `task_id`)
   * per claim. Poll each via `getStatus` / `wait`. Every text must match a
   * claim offered in the prior interrupt — the server rejects anything else.
   */
  async select(
    taskId: string,
    input: SelectInput,
    options?: RequestOptions,
  ): Promise<Result<BatchAccepted>> {
    const id = requirePathId("select", "task_id", taskId);
    requireObject(input, "select()", "input");
    // The list the API reads (`resolve_list_input`): `texts` when it holds
    // an item with text, else `claims`; else, as before, `claims` when it has
    // items and `texts` otherwise. It is sent as `texts`.
    const withText = (v: unknown) =>
      Array.isArray(v) &&
      (v as unknown[]).some((item) => typeof item === "string" && hasText(item));
    const chosen = withText(input.texts)
      ? input.texts
      : input.claims && input.claims.length > 0
        ? input.claims
        : input.texts;
    // Refused locally only where the API would refuse, in its words: it strips
    // every item, drops the blank ones and answers "claims is required." when
    // nothing is left. Only a list (empty, or) of strings that are all blank
    // counts: one with some blank items is sent unchanged (the API drops
    // them), and an item that is not a string (`null`, a hole in a sparse
    // list) or a `claims` that is not a list (from JavaScript) is the API's
    // to judge.
    let nothingLeft = chosen === undefined || chosen === null;
    if (Array.isArray(chosen)) {
      nothingLeft = true;
      for (let i = 0; i < chosen.length; i++) {
        const item: unknown = chosen[i];
        if (typeof item !== "string" || hasText(item)) nothingLeft = false;
      }
    }
    if (nothingLeft) {
      const absent = input.claims === undefined && input.texts === undefined;
      // `param` names the field that list came in.
      const field = chosen !== undefined && chosen === input.texts ? "texts" : "claims";
      throw blankInput(
        absent ? BLANK_SENTENCES.absent("claims") : BLANK_SENTENCES.list,
        "empty_list",
        "Pass the claims to check, as offered, in `claims`.",
        absent ? "claims" : field,
      );
    }
    const call = resolveCall(this, options, "select()");
    // One key per call, reused across its own retries, so a retried select
    // does not start (and charge for) the chosen claims twice.
    const idempotencyKey = await callIdempotencyKey(input);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const accepted = await this.request<BatchAccepted>({
      method: "POST",
      path: `/verify/${id}/select`,
      json: { texts: chosen },
      headers,
      ...transportOf(call),
    });
    return asResult(aliased(this, normalizeBatchAccepted, accepted));
  }

  /**
   * One non-blocking poll of a task.
   *
   * On a completed task, throws {@link LenzGoneError} (HTTP 410) when the
   * account's retention period has removed the verification. A running task
   * never answers 410. A `completed` status that carries no `result` (absent
   * or `null`; the API never sends one) throws {@link LenzInvalidResponseError}
   * with the answer's status, headers and body, in both `legacyAliases` modes
   * (since 3.2; it was returned as the status).
   */
  async getStatus(
    taskId: string,
    /**
     * The request options, plus `deadlineAt`. The waits poll through this
     * method and pass the per-attempt timeout, their absolute `Date.now()`
     * deadline, and their own `signal` and `headers`. An override may ignore
     * them; the wait still ends at its deadline, and at its signal.
     */
    options?: GetStatusOptions,
  ): Promise<TaskStatus> {
    const id = requirePathId("getStatus", "task_id", taskId);
    const call = resolveCall(this, options, "getStatus()");
    const deadlineAt = options?.deadlineAt;
    const body = await this.request<TaskStatus>({
      method: "GET",
      path: `/verify/status/${id}`,
      ...transportOf(call),
      ...(deadlineAt !== undefined ? { deadlineAt } : {}),
    });
    // The API never ends a run as completed without its verification (an
    // expired one answers 410): such an answer cannot be read, in either mode.
    if (completedWithoutResult(body)) throw noResult(body);
    return aliased(this, normalizeTaskStatus, body);
  }

  /**
   * Stop a verification. A cancelled run is not charged and saves nothing.
   *
   * Answers for every run of yours, whatever its state. `cancelled: true`
   * means the run is cancelled, by this call or an earlier one (so a repeat,
   * or a retry after a lost response, answers `true` again). `cancelled:
   * false` means it was not cancelled and nothing changed: `status` is the
   * run's status, normally `completed` (the verification exists and was
   * charged as usual) or `failed`. A task that `select` already resolved
   * answers `cancelled: false` with `needs_input`; cancel the task ids
   * `select` returned. Cancelling is safe to repeat, so the call sends no
   * Idempotency-Key and is retried like any other request.
   *
   * Throws {@link LenzNotFoundError} (404) for a task that does not exist, is
   * not yours, or was started on the website. A review's verification cannot be
   * cancelled on its own: the API answers 409 with code `use_review_cancel`
   * (a {@link LenzError}, not retryable); stop the review with
   * {@link Lenz.cancelReview} instead. Throws {@link LenzAPIError} when a 200
   * carries no cancel result.
   */
  async cancel(taskId: string, options?: RequestOptions): Promise<Result<CancelResult>> {
    requirePathId("cancel", "task_id", taskId);
    const call = resolveCall(this, options, "cancel()");
    return asResult(await this._cancelTask(taskId, transportOf(call)));
  }

  private async _cancelTask(
    taskId: string,
    transport: Partial<SendOptions>,
  ): Promise<CancelResult> {
    const id = requirePathId("cancel", "task_id", taskId);
    const path = `/verify/${id}/cancel`;
    const body = await this.request<unknown>({ method: "POST", path, ...transport });
    const result = body as Partial<CancelResult> | null;
    if (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      result.task_id !== taskId ||
      typeof result.cancelled !== "boolean" ||
      typeof result.status !== "string"
    ) {
      // Another task's body, or not a cancel result: a LenzInvalidResponseError
      // with the answer, as cancelReview / cancelCitecheck throw.
      throw invalidShape(
        body,
        `POST ${path} answered without a cancel result.`,
        "The response carries no task_id (this task's), cancelled and status.",
        "Read the run with getStatus(taskId); contact support with the request id if this persists.",
      );
    }
    return body as CancelResult;
  }

  async usage(options?: RequestOptions): Promise<Result<Usage>> {
    const call = resolveCall(this, options, "usage()");
    const usage = await this.request<Usage>({
      method: "GET",
      path: "/me/usage",
      ...transportOf(call),
    });
    // Both response shapes: `credits.extra` / `credits.bonus` (the same
    // number), `quota_resets_at`, and the per-capability blocks, recomputed
    // from `credits` and `costs` when the server sends only the pool.
    return asResult(aliased(this, normalizeUsage, usage));
  }

  // ── Review: the whole recipe in one call ──

  /**
   * Start a review of a draft (text up to 150,000 characters, or one public http(s) URL to a web page,
   * Google Doc, direct PDF URL (.pdf and arxiv.org/pdf/<id>), YouTube video, direct image (.png, .jpg, .webp), or direct audio (.mp3, .m4a, .wav, .ogg, .webm)): Lenz extracts statements and citations,
   * runs the applicable verifiers (`fact`, `citation`, `math`, `logic`, `reference`), and returns unified `findings[]`,
   * `unchecked[]`, and `suggestion` (`rewrite` and `edits`).
   * Returns the receipt at once; read the review with `getReview`, wait with
   * `reviewAndWait`, or receive `review.completed` at your webhook.
   *
   * Pass `maxChecks` (`>= 0`, no upper cap; checks all extracted statements and citations when omitted) to cap total checks across verifiers, and
   * `suggestEdits: true` to compute minimal span replacements (`finding.suggestion.edits`).
   * Each fact statement costs 1 check (fuller fact investigations inside `/review` carry 0 extra charge),
   * each checked citation costs 1 check, and internal `math` / `visual` / `logic` / `reference` verifiers cost 0 checks
   * when clean and 1 check when an issue is surfaced.
   *
   * A resend with the same `idempotencyKey` within 24 hours returns the same
   * review; a new key is a new review.
   */
  async review(input: ReviewInput, options?: RequestOptions): Promise<Result<ReviewStarted>> {
    requireObject(input, "review()", "input");
    reviewText(input);
    const call = resolveCall(this, options, "review()");
    return asResult(
      await this._submitReview(
        input,
        await jobIdempotencyKey(input),
        transportOf(call),
        "review()",
      ),
    );
  }

  private async _submitReview(
    input: ReviewInput,
    idempotencyKey: string | undefined,
    transport: Partial<SendOptions> = {},
    where = "review()",
  ): Promise<ReviewStarted> {
    const body: Record<string, unknown> = { text: input.text };
    const context = resolveReviewContext(input, where);
    if (context !== undefined) {
      body.context = context;
    }
    if (input.language) body.language = input.language;
    // Three states: omitted or null → the credential's default URL;
    // "" → no webhook for this review; a URL → that URL.
    if (input.webhookUrl !== undefined && input.webhookUrl !== null) {
      body.webhook_url = input.webhookUrl;
    }
    body.visibility = input.visibility ?? "private";
    const maxChecks = resolveMaxChecks(input as unknown as Record<string, unknown>, where);
    if (maxChecks !== undefined) {
      body.max_checks = maxChecks;
    }
    const verifiers = resolveVerifiers(input as unknown as Record<string, unknown>, where);
    if (verifiers !== undefined) {
      body.verifiers = verifiers;
    }
    if (input.suggestEdits) body.suggest_edits = true;
    const escalate: Record<string, unknown> = {};
    if (input.verdicts !== undefined) escalate.verdicts = input.verdicts;
    if (input.confidence !== undefined) escalate.confidence = input.confidence;
    if (input.maxAssessments !== undefined) escalate.max_assessments = input.maxAssessments;
    if (input.maxVerifications !== undefined) escalate.max_verifications = input.maxVerifications;
    // 0 means no citation check, the server default: sent as nothing, so the
    // body (and what its idempotency key covers) is what it is without it.
    if (input.maxCitations) escalate.max_citations = input.maxCitations;
    if (Object.keys(escalate).length > 0) body.escalate = escalate;
    const suppliedSources = resolveSuppliedSources(
      input as unknown as Record<string, unknown>,
      where,
    );
    if (suppliedSources !== undefined) {
      body.supplied_sources = suppliedSources;
    }
    const excludeSources = resolveExcludeSources(
      input as unknown as Record<string, unknown>,
      where,
    );
    if (excludeSources !== undefined) {
      body.exclude_sources = excludeSources;
    }
    try {
      return settled(
        await this.request<ReviewStarted>({
          method: "POST",
          path: "/review",
          json: body,
          headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
          conflictReceipt: "review_id",
          ...transport,
        }),
        false,
      );
    } catch (exc) {
      // A retried submit whose first attempt created the review (its socket
      // dropped before the 202 arrived) meets the review still being created
      // under the same key. When the server names it, that IS the receipt.
      const reviewId = exc instanceof LenzError ? exc.body?.["review_id"] : undefined;
      if (
        exc instanceof LenzError &&
        exc.statusCode === 409 &&
        exc.code === "idempotency_conflict" &&
        typeof reviewId === "string" &&
        reviewId !== ""
      ) {
        // `raw`: the 409's body, the answer that settled the call.
        return conflictReceipt({ review_id: reviewId, status: "queued" }, exc);
      }
      throw exc;
    }
  }

  /**
   * Read a review. `{ triage: ["fix", "review"] }` filters `findings[]` to the
   * given buckets. `{ runId }` selects which continuation run
   * `review.continuation` reports; omit it for the active or most recent one.
   * `{ view: "issues" }` (deprecated: use `triage`) returns the envelope
   * without `claims[]`: the issues, the failures and the summary.
   *
   * Throws {@link LenzGoneError} (HTTP 410) when the review was purged.
   */
  getReview(reviewId: string): Promise<Result<ReviewFull>>;
  getReview(
    reviewId: string,
    opts: { view: "issues"; triage?: undefined; runId?: string; run_id?: string } & RequestOptions,
  ): Promise<Result<ReviewIssues>>;
  getReview(
    reviewId: string,
    opts: {
      view: "full";
      triage?: readonly FindingTriage[];
      runId?: string;
      run_id?: string;
    } & RequestOptions,
  ): Promise<Result<ReviewFull>>;
  getReview(
    reviewId: string,
    opts: {
      view?: undefined;
      triage?: readonly FindingTriage[];
      runId?: string;
      run_id?: string;
    } & RequestOptions,
  ): Promise<Result<ReviewFull>>;
  getReview(
    reviewId: string,
    opts?: GetReviewOptions & RequestOptions,
  ): Promise<Result<ReviewFull> | Result<ReviewIssues>>;
  async getReview(
    reviewId: string,
    opts: GetReviewOptions & RequestOptions = {},
  ): Promise<Result<ReviewFull> | Result<ReviewIssues>> {
    requirePathId("getReview", "review_id", reviewId);
    requireObject(opts, "getReview()", "options");
    const call = resolveCall(this, opts, "getReview()");
    return asResult(
      await this._getReview(reviewId, opts, {
        ...transportOf(call),
        authRequired: false,
        authOptional: true,
      }),
    );
  }

  // ── Citation check: the check on its own ──

  /**
   * Start a citation check: does each source the text cites (or each pair
   * sent) say what the statement says it does? Send exactly one of `text`
   * and `pairs`; `maxCitations` goes with `text`. Returns the receipt at once;
   * read the check with `getCitecheck`, wait with `citecheckAndWait`, or
   * receive `citecheck.completed` at your webhook.
   */
  async citecheck(
    input: CitecheckInput,
    options?: RequestOptions,
  ): Promise<Result<CitecheckStarted>> {
    requireObject(input, "citecheck()", "input");
    const body = citecheckBody(input);
    const call = resolveCall(this, options, "citecheck()");
    return asResult(
      await this._submitCitecheck(body, await jobIdempotencyKey(input), transportOf(call)),
    );
  }

  private async _submitCitecheck(
    body: Record<string, unknown>,
    idempotencyKey: string | undefined,
    transport: Partial<SendOptions> = {},
  ): Promise<CitecheckStarted> {
    try {
      return settled(
        await this.request<CitecheckStarted>({
          method: "POST",
          path: "/citecheck",
          json: body,
          headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
          conflictReceipt: "citecheck_id",
          ...transport,
        }),
        false,
      );
    } catch (exc) {
      // A retried submit that meets the first attempt's check still being
      // created: when the server names it, that IS the receipt.
      const named = exc instanceof LenzError ? exc.body?.["citecheck_id"] : undefined;
      if (
        exc instanceof LenzError &&
        exc.statusCode === 409 &&
        exc.code === "idempotency_conflict" &&
        typeof named === "string" &&
        named !== ""
      ) {
        return conflictReceipt({ citecheck_id: named, status: "queued" }, exc);
      }
      throw exc;
    }
  }

  /**
   * Read a citation check. Throws {@link LenzGoneError} (HTTP 410) once the
   * account's retention period has removed it.
   */
  async getCitecheck(citecheckId: string, options?: RequestOptions): Promise<Result<Citecheck>> {
    requirePathId("getCitecheck", "citecheck_id", citecheckId);
    const call = resolveCall(this, options, "getCitecheck()");
    return asResult(await this._getCitecheck(citecheckId, transportOf(call)));
  }

  private async _getCitecheck(
    citecheckId: string,
    transport: Partial<SendOptions> = {},
  ): Promise<Citecheck> {
    const body = await this._readCitecheck(citecheckId, transport);
    return keepRaw(body, withCitecheckDefaults(body, aliasesOn(this)) as Citecheck);
  }

  /** The body as the server sent it, before any default is filled. */
  private async _readCitecheck(
    citecheckId: string,
    transport: Partial<SendOptions> = {},
  ): Promise<unknown> {
    const id = requirePathId("getCitecheck", "citecheck_id", citecheckId);
    return this.request<unknown>({
      method: "GET",
      path: `/citechecks/${id}`,
      ...transport,
    });
  }

  /**
   * Stop a citation check. Returns the check as it stands afterwards (as
   * `getCitecheck` returns it): `status: "cancelled"`, or unchanged
   * (`completed`, `failed`) when it had already ended. Cancelling again is
   * safe, so the call sends no Idempotency-Key.
   *
   * Throws {@link LenzNotFoundError} (404) for a check that does not exist
   * or is not yours, and {@link LenzGoneError} (HTTP 410) once the account's
   * retention period has removed it.
   */
  async cancelCitecheck(citecheckId: string, options?: RequestOptions): Promise<Result<Citecheck>> {
    requirePathId("cancelCitecheck", "citecheck_id", citecheckId);
    const call = resolveCall(this, options, "cancelCitecheck()");
    return asResult(await this._cancelCitecheck(citecheckId, transportOf(call)));
  }

  private async _cancelCitecheck(
    citecheckId: string,
    transport: Partial<SendOptions>,
  ): Promise<Citecheck> {
    const id = requirePathId("cancelCitecheck", "citecheck_id", citecheckId);
    const body = await this.request<unknown>({
      method: "POST",
      path: `/citechecks/${id}/cancel`,
      ...transport,
    });
    if (!isJobBody(body, "citecheck_id", citecheckId, CITECHECK_LISTS)) {
      throw unexpectedAnswer("POST", `/citechecks/${id}/cancel`, body);
    }
    return keepRaw(body, withCitecheckDefaults(body, aliasesOn(this)) as Citecheck);
  }

  /**
   * Start a citation check and poll it until it ends; returns the completed
   * check. Polls on its `poll_after_seconds` (never tighter than 5 s) and
   * calls `onUpdate` on every poll whose body changed. Throws
   * {@link CitecheckFailedError} when the check ends `failed` or `cancelled` and
   * {@link CitecheckTimeoutError} (carrying the last body seen) at the
   * deadline, which bounds every poll. The deadline starts after the submit
   * (since 3.0), which makes its attempts with the client's timeout and the
   * retries of `opts.maxRetries` (else the client's); `timeoutMs` of 0 or
   * less reads the check once.
   */
  async citecheckAndWait(
    input: CitecheckInput,
    opts: CitecheckAndWaitOptions = {},
  ): Promise<Result<Citecheck>> {
    requireObject(input, "citecheckAndWait()", "input");
    requireObject(opts, "citecheckAndWait()", "options");
    checkWaitBudget(opts.timeoutMs, "citecheckAndWait()");
    // Read once, with the other options: a later change to `opts` changes nothing.
    const timeoutMs = opts.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    const onUpdate = opts.onUpdate;
    const body = citecheckBody(input);
    const call = resolveCall(this, opts, "citecheckAndWait()", "submitWait");
    const cancelOnAbort = opts.cancelOnAbort === true;
    const idempotencyKey = await jobIdempotencyKey(input);
    return asResult(
      await withIdempotencyKey(idempotencyKey, async () => {
        const started = await this._submitCitecheck(body, idempotencyKey, transportOf(call));
        const replayed = wasIdempotentReplayed(started);
        const citecheckId = acceptedId("citecheck_id", started.citecheck_id, started);
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        return this._cancellingOnAbort(
          cancelOnAbort,
          call,
          "citecheck",
          () => (ended.value ? [] : [citecheckId]),
          () =>
            withAbortContext({ citecheckId }, () =>
              this._waitCitecheck(
                citecheckId,
                deadline,
                timeoutMs,
                onUpdate,
                call,
                ended,
                replayed,
              ),
            ),
        );
      }),
    );
  }

  private _waitCitecheck(
    citecheckId: string,
    deadline: number,
    timeoutMs: number,
    onUpdate: CitecheckAndWaitOptions["onUpdate"],
    call: Call,
    ended?: { value: boolean },
    idempotentReplayed?: boolean,
  ): Promise<Citecheck> {
    return this._waitJob<Citecheck>({
      deadline,
      path: `/citechecks/${citecheckId}`,
      id: ["citecheck_id", citecheckId],
      call,
      ...(ended ? { ended } : {}),
      ...(idempotentReplayed !== undefined ? { idempotentReplayed } : {}),
      // The raw body, so the guard judges what the server sent: a default
      // filled first would let a bare `{citecheck_id, status}` pass as a result.
      read: async (transport) => {
        const raw = await this._readCitecheck(citecheckId, transport);
        // Both response shapes' names, on a body that already passes as this
        // check, so the guard still judges what the server sent.
        return isCitecheckBody(raw, citecheckId) && aliasesOn(this)
          ? keepRaw(raw, normalizeCitecheck(raw))
          : raw;
      },
      isBody: (body) => isCitecheckBody(body, citecheckId),
      // The error is the same either way: built from the body with the 2.x names.
      failed: (check) => new CitecheckFailedError(withCitecheckDefaults(check)),
      timedOut: (last) => new CitecheckTimeoutError(citecheckId, last, timeoutMs),
      onUpdate,
    });
  }

  // ── Verifier check (`POST /check`, `GET /checks/{check_id}`, `POST /checks/{check_id}/cancel`) ──

  /**
   * Run a specific verifier (`"fact"`, `"citation"`, `"math"`, or `"logic"`)
   * on 1 to 20 statements (`POST /api/v1/check`). `"visual"` and `"reference"` are rejected here;
   * they run inside {@link review} / {@link reviewFile}.
   *
   * Returns a completed `CheckResult` (`status: "completed"`, with `findings[]`)
   * when the verifier completes synchronously (`math`, `logic`, or cached `fact`),
   * or a queued `CheckResult` (`status: "queued"`) for async runs (`fact`,
   * `citation`, or `wait: false`). Use {@link checkAndWait} to automatically wait for
   * async checks to finish.
   *
   * Pricing: 1 check per item, whether or not an issue is found (cached answers,
   * unchecked citations and failed rows cost 0).
   */
  async check(options: CheckOptions, reqOptions?: RequestOptions): Promise<Result<CheckResult>> {
    requireObject(options, "check()", "options");
    const body = checkBody(options);
    const mergedReqOpts: RequestOptions = {
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
      ...(options.headers !== undefined ? { headers: options.headers } : {}),
      ...(reqOptions ?? {}),
    };
    const call = resolveCall(this, mergedReqOpts, "check()");
    const idempotencyKey = await jobIdempotencyKey({
      idempotency: options.idempotency,
      idempotencyKey: options.idempotencyKey ?? options.idempotency_key,
    });
    return asResult(await this._submitCheck(body, idempotencyKey, transportOf(call)));
  }

  private async _submitCheck(
    body: Record<string, unknown>,
    idempotencyKey: string | undefined,
    transport: Partial<SendOptions> = {},
  ): Promise<CheckResult> {
    try {
      const raw = await this.request<CheckResult>({
        method: "POST",
        path: "/check",
        json: body,
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
        conflictReceipt: "check_id",
        ...transport,
      });
      return settled(keepRaw(raw, withCheckDefaults(raw, aliasesOn(this)) as CheckResult), false);
    } catch (exc) {
      const named = exc instanceof LenzError ? exc.body?.["check_id"] : undefined;
      if (
        exc instanceof LenzError &&
        exc.statusCode === 409 &&
        exc.code === "idempotency_conflict" &&
        typeof named === "string" &&
        named !== ""
      ) {
        return conflictReceipt(
          withCheckDefaults({
            check_id: named,
            verifier: (body["verifier"] as CheckResult["verifier"]) ?? "fact",
            status: "queued",
            result: null,
            outcome: null,
            created_at: "",
            completed_at: null,
            language: (body["language"] as string) ?? "en",
            poll_after_seconds: null,
            credits: { charged: 0 },
            findings: [],
            failure: null,
          }),
          exc,
        );
      }
      throw exc;
    }
  }

  /**
   * Read a `/check` run by id (`GET /api/v1/checks/{check_id}`).
   */
  async getCheck(checkId: string, options?: RequestOptions): Promise<Result<CheckResult>> {
    requirePathId("getCheck", "check_id", checkId);
    const call = resolveCall(this, options, "getCheck()");
    return asResult(await this._getCheck(checkId, transportOf(call)));
  }

  private async _getCheck(
    checkId: string,
    transport: Partial<SendOptions> = {},
  ): Promise<CheckResult> {
    const body = await this._readCheck(checkId, transport);
    return keepRaw(body, withCheckDefaults(body, aliasesOn(this)) as CheckResult);
  }

  private async _readCheck(
    checkId: string,
    transport: Partial<SendOptions> = {},
  ): Promise<unknown> {
    const id = requirePathId("getCheck", "check_id", checkId);
    return this.request<unknown>({
      method: "GET",
      path: `/checks/${id}`,
      ...transport,
    });
  }

  /**
   * Cancel an in-flight `/check` run (`POST /api/v1/checks/{check_id}/cancel`).
   */
  async cancelCheck(checkId: string, options?: RequestOptions): Promise<Result<CheckResult>> {
    requirePathId("cancelCheck", "check_id", checkId);
    const call = resolveCall(this, options, "cancelCheck()");
    return asResult(await this._cancelCheck(checkId, transportOf(call)));
  }

  /**
   * List the account's checks (`GET /api/v1/checks`), newest first, paginated.
   *
   * Filter optionally by `verifier` (`"fact"`, `"citation"`, `"math"`, `"logic"`),
   * parent `reviewId`, `status` (`"queued"`, `"running"`, `"completed"`, `"failed"`,
   * `"cancelled"`), or ISO-8601 `createdAfter`.
   */
  async listChecks(
    input: ListChecksInput = {},
    options?: RequestOptions,
  ): Promise<Result<CheckListPage>> {
    requireObject(input, "listChecks()", "input");
    if (options !== undefined) requireObject(options, "listChecks()", "options");
    const {
      page: rawPage,
      pageSize,
      verifier,
      reviewId,
      status,
      createdAfter,
      ...reqInput
    } = input;
    const page = checkOptionalPage(rawPage, "listChecks()");
    checkPageSize(pageSize, "listChecks");
    if (
      verifier !== undefined &&
      (typeof verifier !== "string" || !VALID_CHECK_LIST_VERIFIERS.has(verifier))
    ) {
      throw argumentError(
        `listChecks(): verifier must be "fact", "citation", "math", or "logic" (got ${shown(verifier)}).`,
        "invalid_argument",
        "verifier",
      );
    }
    if (
      status !== undefined &&
      (typeof status !== "string" || !VALID_CHECK_LIST_STATUSES.has(status))
    ) {
      throw argumentError(
        `listChecks(): status must be "queued", "running", "completed", "failed", or "cancelled" (got ${shown(status)}).`,
        "invalid_argument",
        "status",
      );
    }
    const trimmedReviewId = checkOptionalNonEmptyString(reviewId, "reviewId", "listChecks()");
    const trimmedCreatedAfter = checkOptionalNonEmptyString(
      createdAfter,
      "createdAfter",
      "listChecks()",
    );
    const mergedReqOpts: RequestOptions = {
      ...reqInput,
      ...(options ?? {}),
    };
    const call = resolveCall(this, mergedReqOpts, "listChecks()");
    const body = await this.request<CheckListPage>({
      method: "GET",
      path: "/checks",
      query: {
        page,
        page_size: pageSize,
        verifier,
        review_id: trimmedReviewId,
        status,
        created_after: trimmedCreatedAfter,
      },
      ...transportOf(call),
    });
    return asResult(aliased(this, (b) => normalizeCheckList(b, true), body));
  }

  /**
   * Delete an owned check (`DELETE /api/v1/checks/{check_id}`).
   *
   * Idempotent: resolves to `true` when the check is deleted or already absent
   * (`200` or `404`).
   */
  async deleteCheck(checkId: string, options?: RequestOptions): Promise<boolean> {
    const id = requirePathId("deleteCheck", "check_id", checkId);
    const call = resolveCall(this, options, "deleteCheck()");
    try {
      await this.request<unknown>({
        method: "DELETE",
        path: `/checks/${id}`,
        ...transportOf(call),
      });
      return true;
    } catch (exc) {
      if (
        exc instanceof LenzError &&
        exc.statusCode === 404 &&
        (!exc.servedVersion || exc.servedVersion === API_VERSION)
      ) {
        return true;
      }
      throw exc;
    }
  }

  // ── Warranty certificates (`GET /certificates`, `GET /certificates/{certificate_id}`) ──

  /**
   * List Covered Verification warranty certificates held by the account
   * (`GET /api/v1/certificates`), newest first, paginated.
   *
   * Filter optionally by `status` (`"covered"`, `"pending_timestamp"`, `"withdrawn"`),
   * originating `reviewId` or `checkId`, or ISO-8601 `createdAfter`.
   */
  async listCertificates(
    input: ListCertificatesInput = {},
    options?: RequestOptions,
  ): Promise<Result<CertificateListPage>> {
    requireObject(input, "listCertificates()", "input");
    if (options !== undefined) requireObject(options, "listCertificates()", "options");
    const { page: rawPage, pageSize, status, reviewId, checkId, createdAfter, ...reqInput } = input;
    const page = checkOptionalPage(rawPage, "listCertificates()");
    checkPageSize(pageSize, "listCertificates");
    if (
      status !== undefined &&
      (typeof status !== "string" || !VALID_CERTIFICATE_STATUSES.has(status))
    ) {
      throw argumentError(
        `listCertificates(): status must be "covered", "pending_timestamp", or "withdrawn" (got ${shown(status)}).`,
        "invalid_argument",
        "status",
      );
    }
    const trimmedReviewId = checkOptionalNonEmptyString(reviewId, "reviewId", "listCertificates()");
    const trimmedCheckId = checkOptionalNonEmptyString(checkId, "checkId", "listCertificates()");
    const trimmedCreatedAfter = checkOptionalNonEmptyString(
      createdAfter,
      "createdAfter",
      "listCertificates()",
    );
    const mergedReqOpts: RequestOptions = {
      ...reqInput,
      ...(options ?? {}),
    };
    const call = resolveCall(this, mergedReqOpts, "listCertificates()");
    const body = await this.request<CertificateListPage>({
      method: "GET",
      path: "/certificates",
      query: {
        page,
        page_size: pageSize,
        status,
        review_id: trimmedReviewId,
        check_id: trimmedCheckId,
        created_after: trimmedCreatedAfter,
      },
      ...transportOf(call),
    });
    return asResult(body);
  }

  /**
   * Download the signed JSON Covered Verification warranty certificate for
   * `certificateId` held by the authenticated account (`GET /api/v1/certificates/{certificate_id}`).
   *
   * Byte-identical to `/certificate/<certificate_id>.json`. Serves issued,
   * pending-timestamp, withdrawn, purged-parent, and rotated certificates.
   */
  async getCertificate(
    certificateId: string,
    options?: RequestOptions,
  ): Promise<Result<WarrantyCertificate>> {
    const id = requirePathId("getCertificate", "certificate_id", certificateId);
    const call = resolveCall(this, options, "getCertificate()");
    return asResult(
      await this.request<WarrantyCertificate>({
        method: "GET",
        path: `/certificates/${id}`,
        ...transportOf(call),
      }),
    );
  }

  private async _cancelCheck(
    checkId: string,
    transport: Partial<SendOptions>,
  ): Promise<CheckResult> {
    const id = requirePathId("cancelCheck", "check_id", checkId);
    const body = await this.request<unknown>({
      method: "POST",
      path: `/checks/${id}/cancel`,
      ...transport,
    });
    if (!isCheckBody(body, checkId)) {
      throw unexpectedAnswer("POST", `/checks/${id}/cancel`, body);
    }
    return keepRaw(body, withCheckDefaults(body, aliasesOn(this)) as CheckResult);
  }

  /**
   * Run a `/check` and wait until it completes (`POST /api/v1/check`, polling
   * `GET /api/v1/checks/{check_id}` when the check runs asynchronously).
   *
   * Throws {@link CheckFailedError} when the check ends `failed` or `cancelled`,
   * and {@link CheckTimeoutError} when the wait reaches `timeoutMs`.
   */
  async checkAndWait(
    options: CheckAndWaitOptions,
    waitOpts: Omit<CheckAndWaitOptions, keyof CheckOptions> & RequestOptions = {},
  ): Promise<Result<CheckResult>> {
    requireObject(options, "checkAndWait()", "options");
    requireObject(waitOpts, "checkAndWait()", "options");
    const timeoutMs = waitOpts.timeoutMs ?? options.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    checkWaitBudget(timeoutMs, "checkAndWait()");
    const onUpdate =
      waitOpts.onUpdate ?? waitOpts.onProgress ?? options.onUpdate ?? options.onProgress;
    const cancelOnAbort = (waitOpts.cancelOnAbort ?? options.cancelOnAbort) === true;
    const body = checkBody(options);
    const mergedCallOpts = {
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.headers !== undefined ? { headers: options.headers } : {}),
      ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
      ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
      ...waitOpts,
      ...(cancelOnAbort ? { cancelOnAbort: true } : {}),
    };
    const call = resolveCall(this, mergedCallOpts, "checkAndWait()", "submitWait");
    const idempotencyKey = await jobIdempotencyKey({
      idempotency: options.idempotency,
      idempotencyKey: options.idempotencyKey ?? options.idempotency_key,
    });
    return asResult(
      await withIdempotencyKey(idempotencyKey, async () => {
        const started = await this._submitCheck(body, idempotencyKey, transportOf(call));
        const replayed = wasIdempotentReplayed(started);
        const checkId = acceptedId("check_id", started.check_id, started);
        if (
          started.status === "completed" ||
          started.status === "failed" ||
          started.status === "cancelled"
        ) {
          return withAbortContext({ checkId }, async () => {
            if (onUpdate) {
              try {
                onUpdate(started);
              } catch {
                // ignore callback error
              }
            }
            throwIfAborted(call.signals);
            if (started.status === "completed") return started;
            throw new CheckFailedError(withCheckDefaults(started));
          });
        }
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        return this._cancellingOnAbort(
          cancelOnAbort,
          call,
          "check",
          () => (ended.value ? [] : [checkId]),
          () =>
            withAbortContext({ checkId }, () =>
              this._waitCheck(checkId, deadline, timeoutMs, onUpdate, call, ended, replayed),
            ),
        );
      }),
    );
  }

  private _waitCheck(
    checkId: string,
    deadline: number,
    timeoutMs: number,
    onUpdate: CheckAndWaitOptions["onUpdate"],
    call: Call,
    ended?: { value: boolean },
    idempotentReplayed?: boolean,
  ): Promise<CheckResult> {
    return this._waitJob<CheckResult>({
      deadline,
      path: `/checks/${checkId}`,
      id: ["check_id", checkId],
      call,
      ...(ended ? { ended } : {}),
      ...(idempotentReplayed !== undefined ? { idempotentReplayed } : {}),
      read: async (transport) => {
        const raw = await this._readCheck(checkId, transport);
        return isCheckBody(raw, checkId) && aliasesOn(this)
          ? keepRaw(raw, withCheckDefaults(normalizeCheck(raw), true))
          : raw;
      },
      isBody: (body): body is CheckResult => isCheckBody(body, checkId),
      failed: (check) => new CheckFailedError(withCheckDefaults(check)),
      timedOut: (last) => new CheckTimeoutError(checkId, last, timeoutMs),
      onUpdate,
    });
  }

  private async _getReview(
    reviewId: string,
    opts: GetReviewOptions,
    transport: Partial<SendOptions> = {},
  ): Promise<ReviewFull | ReviewIssues> {
    const id = requirePathId("getReview", "review_id", reviewId);
    if (opts.view !== undefined && opts.view !== "full" && opts.view !== "issues") {
      throw argumentError(
        `getReview(): view must be "full" or "issues" (got ${JSON.stringify(opts.view)}).`,
        "invalid_argument",
        "view",
      );
    }
    const validTriage = new Set(["fix", "review", "ok", "not_checked"]);
    let triageList: string[] | undefined;
    if (opts.triage !== undefined) {
      if (!Array.isArray(opts.triage)) {
        throw argumentError(
          'getReview(): triage must be an array of "fix", "review", "ok", or "not_checked".',
          "invalid_argument",
          "triage",
        );
      }
      triageList = [];
      for (const item of opts.triage) {
        if (typeof item !== "string" || !validTriage.has(item)) {
          throw argumentError(
            `getReview(): triage values must be "fix", "review", "ok", or "not_checked" (got ${JSON.stringify(item)}).`,
            "invalid_argument",
            "triage",
          );
        }
        triageList.push(item);
      }
      if (triageList.length > 0 && opts.view === "issues") {
        throw argumentError(
          'getReview(): cannot combine view: "issues" with triage.',
          "invalid_argument",
          "triage",
        );
      }
      if (triageList.length === 0) triageList = undefined;
    }
    const runId = resolveRunId(opts as unknown as Record<string, unknown>, "getReview()");
    const query: SendOptions["query"] = {};
    if (opts.view && opts.view !== "full") query["view"] = opts.view;
    if (triageList) query["triage"] = triageList;
    if (runId !== undefined) query["run_id"] = runId;
    const body = await this.request<ReviewFull | ReviewIssues>({
      method: "GET",
      path: `/reviews/${id}`,
      query: Object.keys(query).length > 0 ? query : undefined,
      ...transport,
    });
    return keepRaw(body, withReviewDefaults(body, aliasesOn(this)));
  }

  /**
   * Check what a finished review left open, without resubmitting the document
   * (`POST /reviews/{review_id}/continue`).
   *
   * With no options, runs every `unchecked[]` item and resumes discovery for
   * any verifier in `pending_verifiers`. Pass `itemIds` to run specific
   * unchecked items or retry failed findings that were not charged, or
   * `verifiers` to limit the run to some verifiers; the two cannot be combined.
   * `maxChecks` caps the run.
   *
   * Resolves to the full {@link ReviewFull} (HTTP 200, 0 checks charged) when
   * nothing eligible remains, or to a {@link ReviewContinueAccepted} receipt
   * (HTTP 202) when a run starts. Only the full review has `findings`, so
   * `"findings" in result` tells them apart. Poll a started run with
   * `getReview(reviewId, { runId })`, wait with
   * {@link Lenz.continueReviewAndWait}, or receive
   * `review.continuation.completed` at the review's webhook.
   *
   * The webhook URL, visibility, language, supplied sources, and source
   * exclusions come from the original review.
   *
   * Throws a {@link LenzError} with `statusCode` 409 and `code`
   * `"review_running"` when a continuation is already active, and
   * {@link LenzGoneError} (HTTP 410, `content_expired`) when the original
   * content has expired.
   */
  async continueReview(
    reviewId: string,
    options?: ContinueReviewOptions,
  ): Promise<Result<ReviewContinueResult>> {
    requirePathId("continueReview", "review_id", reviewId);
    if (options !== undefined && options !== null) {
      requireObject(options, "continueReview()", "options");
    }
    const body = continueReviewBody(options ?? undefined, "continueReview()");
    const call = resolveCall(this, options, "continueReview()");
    const idempotencyKey = await jobIdempotencyKey({
      idempotency: options?.idempotency,
      idempotencyKey: options?.idempotencyKey ?? options?.idempotency_key,
    });
    return asResult(
      await withIdempotencyKey(idempotencyKey, () =>
        this._submitContinueReview(reviewId, body, idempotencyKey, transportOf(call)),
      ),
    );
  }

  private async _submitContinueReview(
    reviewId: string,
    body: Record<string, unknown>,
    idempotencyKey: string | undefined,
    transport: Partial<SendOptions> = {},
  ): Promise<ReviewContinueResult> {
    const id = requirePathId("continueReview", "review_id", reviewId);
    try {
      const raw = await this.request<unknown>({
        method: "POST",
        path: `/reviews/${id}/continue`,
        json: body,
        headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {},
        conflictReceipt: "run_id",
        ...transport,
      });
      if (isReviewBody(raw, reviewId) && Array.isArray(raw.findings)) {
        return settled(keepRaw(raw, withReviewDefaults(raw, aliasesOn(this)) as ReviewFull), false);
      }
      if (isContinueAcceptedBody(raw, reviewId)) {
        const out: ReviewContinueAccepted = aliasesOn(this)
          ? keepRaw(raw, {
              ...raw,
              continuation: normalizeReviewContinuation(raw.continuation) as ReviewContinuation,
            })
          : raw;
        return settled(out, false);
      }
      throw unexpectedAnswer("POST", `/reviews/${id}/continue`, raw);
    } catch (exc) {
      const namedRunId = exc instanceof LenzError ? exc.body?.["run_id"] : undefined;
      if (
        exc instanceof LenzError &&
        exc.statusCode === 409 &&
        exc.code === "idempotency_conflict" &&
        typeof namedRunId === "string" &&
        namedRunId !== ""
      ) {
        return conflictReceipt<ReviewContinueAccepted>(
          {
            review_id: reviewId,
            continuation: {
              run_id: namedRunId,
              status: "queued",
              progress: { total: 0, completed: 0, failed: 0, remaining: 0 },
              credits: { charged: 0 },
              failure: null,
            },
            poll_after_seconds: null,
          },
          exc,
        );
      }
      throw exc;
    }
  }

  /**
   * Continue a review and poll it until the continuation ends; returns the
   * full review, with new results in `findings[]`.
   *
   * When nothing eligible remains (HTTP 200), returns the review at once.
   * Otherwise polls `getReview(reviewId, { runId })` until
   * `continuation.status` is `"completed"`, `"failed"`, or `"cancelled"`. A
   * failed or cancelled continuation is returned, not thrown: read
   * `continuation.status` and `continuation.failure`.
   *
   * Takes the options of {@link Lenz.continueReview} plus `timeoutMs` (default
   * 10 min), `onUpdate`, and `cancelOnAbort`, which cancels only this
   * continuation. Throws {@link ReviewTimeoutError} at the deadline (the
   * continuation keeps running) and {@link LenzAbortError} when `signal` fires.
   *
   * ```ts
   * const review = await client.continueReviewAndWait(reviewId, { maxChecks: 20 });
   * console.log(review.continuation?.status, review.findings.length);
   * ```
   */
  async continueReviewAndWait(
    reviewId: string,
    options: ContinueReviewAndWaitOptions = {},
  ): Promise<Result<ReviewFull>> {
    requirePathId("continueReviewAndWait", "review_id", reviewId);
    requireObject(options, "continueReviewAndWait()", "options");
    checkWaitBudget(options.timeoutMs, "continueReviewAndWait()");
    const body = continueReviewBody(options, "continueReviewAndWait()");
    const timeoutMs = options.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    const onUpdate = options.onUpdate;
    const call = resolveCall(this, options, "continueReviewAndWait()", "submitWait");
    const cancelOnAbort = options.cancelOnAbort === true;
    const idempotencyKey = await jobIdempotencyKey({
      idempotency: options.idempotency,
      idempotencyKey: options.idempotencyKey ?? options.idempotency_key,
    });
    return asResult(
      await withIdempotencyKey(idempotencyKey, async () => {
        const started = await this._submitContinueReview(
          reviewId,
          body,
          idempotencyKey,
          transportOf(call),
        );
        const replayed = wasIdempotentReplayed(started);
        if (isReviewBody(started, reviewId)) {
          return withAbortContext({ reviewId }, async () => {
            if (onUpdate) {
              try {
                onUpdate(started);
              } catch {
                // A caller's bug must not break the wait.
              }
            }
            throwIfAborted(call.signals);
            return started;
          });
        }
        const runId = acceptedId("run_id", started.continuation.run_id, started);
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        return this._cancellingOnAbort(
          cancelOnAbort,
          call,
          "review",
          () => (ended.value ? [] : [reviewId]),
          () =>
            withAbortContext({ reviewId, runId }, () =>
              this._waitJob<ReviewFull>({
                deadline,
                path: `/reviews/${encodeURIComponent(reviewId)}`,
                id: ["review_id", reviewId],
                call,
                read: (transport) => this._getReview(reviewId, { runId }, transport),
                isBody: (res): res is ReviewFull =>
                  isReviewBody(res, reviewId) && isContinuationBlock(res.continuation, runId),
                statusOf: (current) => current.continuation!.status,
                rawStatusOf: (raw) =>
                  isPlainObject(raw) &&
                  isPlainObject(raw["continuation"]) &&
                  raw["continuation"]["run_id"] === runId
                    ? raw["continuation"]["status"]
                    : undefined,
                returnOnFailedOrCancelled: true,
                failed: (review) => new ReviewFailedError(withReviewDefaults(review)),
                timedOut: (last) => new ReviewTimeoutError(reviewId, last, timeoutMs, runId),
                onUpdate,
                ended,
                idempotentReplayed: replayed,
              }),
            ),
          runId,
        );
      }),
    );
  }

  /**
   * Stop a review, including the verifications it started. Returns the review
   * as it stands afterwards (the full view, as `getReview` returns it):
   * `status: "cancelled"`, or unchanged (`completed`, `failed`) when it had
   * already ended with no active continuation. Cancelling again is safe, so the
   * call sends no Idempotency-Key.
   *
   * Pass `runId` to cancel only that run: the review itself, or a
   * continuation's `run_id`. A delayed retry then never stops a newer
   * continuation. Cancelling a continuation on a finished review leaves the
   * review's `status` unchanged and sets `continuation.status` to `"cancelled"`.
   *
   * Throws {@link LenzNotFoundError} (404) for a review that does not exist
   * or is not yours, and {@link LenzGoneError} (HTTP 410) when the review was
   * purged.
   */
  async cancelReview(reviewId: string, options?: CancelReviewOptions): Promise<Result<ReviewFull>> {
    requirePathId("cancelReview", "review_id", reviewId);
    const runId =
      options && typeof options === "object" && !Array.isArray(options)
        ? resolveRunId(options as unknown as Record<string, unknown>, "cancelReview()")
        : undefined;
    const call = resolveCall(this, options, "cancelReview()");
    return asResult(await this._cancelReview(reviewId, transportOf(call), runId));
  }

  /**
   * Delete an owned review (`DELETE /reviews/{review_id}`).
   *
   * Idempotent: resolves to `true` when the review is deleted or already
   * absent (`200` or `404`).
   */
  async deleteReview(reviewId: string, options?: RequestOptions): Promise<boolean> {
    const id = requirePathId("deleteReview", "review_id", reviewId);
    const call = resolveCall(this, options, "deleteReview()");
    try {
      await this.request<unknown>({
        method: "DELETE",
        path: `/reviews/${id}`,
        ...transportOf(call),
      });
      return true;
    } catch (exc) {
      if (
        exc instanceof LenzError &&
        exc.statusCode === 404 &&
        (!exc.servedVersion || exc.servedVersion === API_VERSION)
      ) {
        return true;
      }
      throw exc;
    }
  }

  private async _cancelReview(
    reviewId: string,
    transport: Partial<SendOptions>,
    runId?: string,
  ): Promise<ReviewFull> {
    const id = requirePathId("cancelReview", "review_id", reviewId);
    const body = await this.request<ReviewFull>({
      method: "POST",
      path: `/reviews/${id}/cancel`,
      query: runId !== undefined ? { run_id: runId } : undefined,
      ...transport,
    });
    if (
      !isPlainObject(body) ||
      body["review_id"] !== reviewId ||
      typeof body["status"] !== "string" ||
      !hasReviewLists(body)
    ) {
      throw unexpectedAnswer("POST", `/reviews/${id}/cancel`, body);
    }
    return keepRaw(body, withReviewDefaults(body, aliasesOn(this)) as ReviewFull);
  }

  /**
   * List reviews of the account, newest first, paginated:
   *
   * ```ts
   * const page = await client.listReviews({ page: 1, pageSize: 20, status: "completed" });
   * console.log(page.items.length, page.total);
   * ```
   *
   * Default query sends `page=1`. Optional `pageSize` (1-100), `status`
   * (`"queued"`, `"running"`, `"completed"`, `"failed"`, or `"cancelled"`),
   * and ISO-8601 `createdAfter` are sent only when set.
   * Throws {@link LenzValidationError} when any option is invalid
   * before any network request.
   */
  async listReviews(options: ListReviewsOptions = {}): Promise<Result<ReviewList>> {
    requireObject(options, "listReviews", "options");
    const { page = 1, pageSize, status, createdAfter, ...opts } = options;
    checkPageSize(pageSize, "listReviews");
    if (
      status !== undefined &&
      (typeof status !== "string" || !VALID_CHECK_LIST_STATUSES.has(status))
    ) {
      throw argumentError(
        `listReviews(): status must be "queued", "running", "completed", "failed", or "cancelled" (got ${shown(status)}).`,
        "invalid_argument",
        "status",
      );
    }
    const trimmedCreatedAfter = checkOptionalNonEmptyString(
      createdAfter,
      "createdAfter",
      "listReviews()",
    );
    const call = resolveCall(this, opts, "listReviews");
    const body = await this.request<ReviewList>({
      method: "GET",
      path: "/reviews",
      query: { page, page_size: pageSize, status, created_after: trimmedCreatedAfter },
      ...transportOf(call),
    });
    return asResult(aliased(this, (b) => normalizeReviewList(b, true), body));
  }

  /**
   * Every review of the account, newest first, across pages:
   *
   * ```ts
   * for await (const r of client.listAllReviews()) console.log(r.review_id);
   * ```
   *
   * One `listReviews` request per page, made when the previous page has been read;
   * starts at `page` (default 1; a page below 1 throws when called) and stops
   * on a short or empty page, or one that reaches `total`. `pageSize` (1-100,
   * checked when called), `status`, and `createdAfter` are applied to every page.
   *
   * The request options apply to every page request; they are checked when
   * `listAllReviews` is called. A `signal` also stops the items of a page already
   * read: once it fires, the next item throws `LenzAbortError`.
   */
  listAllReviews(options: ListReviewsOptions = {}): AsyncIterable<ReviewListItem> {
    requireObject(options, "listAllReviews", "options");
    const { page, pageSize, status, createdAfter, ...opts } = options;
    const first = startPage(page, "listAllReviews()");
    checkPageSize(pageSize, "listAllReviews");
    if (
      status !== undefined &&
      (typeof status !== "string" || !VALID_CHECK_LIST_STATUSES.has(status))
    ) {
      throw argumentError(
        `listAllReviews(): status must be "queued", "running", "completed", "failed", or "cancelled" (got ${shown(status)}).`,
        "invalid_argument",
        "status",
      );
    }
    const trimmedCreatedAfter = checkOptionalNonEmptyString(
      createdAfter,
      "createdAfter",
      "listAllReviews()",
    );
    const call = resolveCall(this, opts, "listAllReviews", "request", false);
    return walkPages(
      (p) =>
        this.listReviews({
          ...call.own,
          page: p,
          pageSize,
          status,
          createdAfter: trimmedCreatedAfter,
        }),
      first,
      call.signals,
    );
  }

  /**
   * Start a review and poll it until it ends; returns the completed review.
   *
   * Polls on the review's `poll_after_seconds` (never tighter than 5 s) and
   * calls `onUpdate` with the review on every poll whose body changed, so a
   * caller can show initial verdicts as soon as they land. Throws
   * {@link ReviewFailedError} when the review ends `failed` or `cancelled` and
   * {@link ReviewTimeoutError} (carrying the last body seen) at the deadline;
   * a transient poll error is retried on the next poll, after the wait the
   * server stated when it stated one (at most 60 s). The deadline starts
   * after the submit (since 3.0; before, it bounded the submit too), and
   * bounds every poll; the submit makes its attempts with the client's
   * timeout and the retries of `opts.maxRetries` (else the client's). The
   * first poll always runs, so a `timeoutMs` of 0 or less reads the review
   * once, and a terminal review it reads is returned or thrown as usual.
   */
  async reviewAndWait(
    input: ReviewInput,
    opts: ReviewAndWaitOptions = {},
  ): Promise<Result<ReviewFull>> {
    requireObject(input, "reviewAndWait()", "input");
    requireObject(opts, "reviewAndWait()", "options");
    checkWaitBudget(opts.timeoutMs, "reviewAndWait()");
    reviewText(input);
    // Read once, with the other options: a later change to `opts` changes nothing.
    const timeoutMs = opts.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    const onUpdate = opts.onUpdate;
    const call = resolveCall(this, opts, "reviewAndWait()", "submitWait");
    const cancelOnAbort = opts.cancelOnAbort === true;
    const idempotencyKey = await jobIdempotencyKey(input);
    return asResult(
      await withIdempotencyKey(idempotencyKey, async () => {
        const started = await this._submitReview(
          input,
          idempotencyKey,
          transportOf(call),
          "reviewAndWait()",
        );
        const replayed = wasIdempotentReplayed(started);
        const reviewId = acceptedId("review_id", started.review_id, started);
        // The wait's clock starts once the review is accepted, as every other
        // wait's does.
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        return this._cancellingOnAbort(
          cancelOnAbort,
          call,
          "review",
          () => (ended.value ? [] : [reviewId]),
          () =>
            withAbortContext({ reviewId }, () =>
              this._waitJob<ReviewFull>({
                deadline,
                path: `/reviews/${reviewId}`,
                id: ["review_id", reviewId],
                call,
                read: (transport) => this._getReview(reviewId, {}, transport),
                isBody: (body) => isReviewBody(body, reviewId),
                // The error is the same either way: built from the body with the 2.x names.
                failed: (review) => new ReviewFailedError(withReviewDefaults(review)),
                timedOut: (last) => new ReviewTimeoutError(reviewId, last, timeoutMs),
                onUpdate,
                ended,
                idempotentReplayed: replayed,
              }),
            ),
          reviewId,
        );
      }),
    );
  }

  /**
   * Upload a `.docx`, `.pdf`, image (`.png`, `.jpg`, `.webp`), or audio (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) file to review.
   *
   * Takes a `Blob`, `ArrayBuffer`, or `Uint8Array`.
   * When passing an `ArrayBuffer` or `Uint8Array` (or a `Blob` without a `name` property),
   * provide `options.filename` (e.g. `{ filename: 'draft.docx' }`).
   */
  async reviewFile(
    file: Blob | ArrayBuffer | Uint8Array,
    options: ReviewFileOptions = {},
  ): Promise<Result<ReviewStarted>> {
    requireObject(options, "reviewFile()", "options");
    const { uploadBlob, filename, isPdf } = resolveUpload(file, options.filename, "reviewFile()");
    checkPdfPageRange(options.startPage, options.endPage, isPdf, "reviewFile()");

    const form = new FormData();
    form.append("file", uploadBlob, filename);

    if (options.language) {
      form.append("language", options.language);
    }
    if (options.visibility) {
      form.append("visibility", options.visibility);
    }
    if (options.webhookUrl !== undefined && options.webhookUrl !== null) {
      form.append("webhook_url", options.webhookUrl);
    }
    if (options.startPage !== undefined) {
      form.append("start_page", String(options.startPage));
    }
    if (options.endPage !== undefined) {
      form.append("end_page", String(options.endPage));
    }
    const maxChecks = resolveMaxChecks(
      options as unknown as Record<string, unknown>,
      "reviewFile()",
    );
    if (maxChecks !== undefined) {
      form.append("max_checks", String(maxChecks));
    }
    const verifiers = resolveVerifiers(
      options as unknown as Record<string, unknown>,
      "reviewFile()",
    );
    if (verifiers !== undefined) {
      form.append("verifiers", JSON.stringify(verifiers));
    }
    if (options.suggestEdits !== undefined) {
      form.append("suggest_edits", options.suggestEdits ? "true" : "false");
    }

    const wireEsc: Record<string, unknown> = {};
    if (options.escalate) {
      requireObject(options.escalate, "reviewFile()", "options.escalate");
      const esc = options.escalate;
      if (esc.verdicts !== undefined) wireEsc.verdicts = esc.verdicts;
      if (esc.confidence !== undefined) wireEsc.confidence = esc.confidence;
      if (esc.maxAssessments !== undefined) wireEsc.max_assessments = esc.maxAssessments;
      if (esc.maxVerifications !== undefined) wireEsc.max_verifications = esc.maxVerifications;
      if (esc.maxCitations !== undefined) wireEsc.max_citations = esc.maxCitations;
      // Flat top-level `options.suggestEdits` wins over nested `escalate.suggestEdits`
      // so we never send conflicting values on the wire.
      if (options.suggestEdits === undefined && esc.suggestEdits !== undefined) {
        wireEsc.suggest_edits = esc.suggestEdits;
      }
    }
    // Flat convenience escalation options merge over or initialize wireEsc
    if (options.verdicts !== undefined) wireEsc.verdicts = options.verdicts;
    if (options.confidence !== undefined) wireEsc.confidence = options.confidence;
    if (options.maxAssessments !== undefined) wireEsc.max_assessments = options.maxAssessments;
    if (options.maxVerifications !== undefined)
      wireEsc.max_verifications = options.maxVerifications;
    if (options.maxCitations !== undefined) {
      wireEsc.max_citations = options.maxCitations;
    }
    if (Object.keys(wireEsc).length > 0) {
      form.append("escalate", JSON.stringify(wireEsc));
    }
    const suppliedSources = resolveSuppliedSources(
      options as unknown as Record<string, unknown>,
      "reviewFile()",
    );
    if (suppliedSources !== undefined) {
      form.append("supplied_sources", JSON.stringify(suppliedSources));
    }
    const excludeSources = resolveExcludeSources(
      options as unknown as Record<string, unknown>,
      "reviewFile()",
    );
    if (excludeSources !== undefined) {
      form.append("exclude_sources", JSON.stringify(excludeSources));
    }

    const call = resolveCall(this, options, "reviewFile()");
    const idempotencyKey = await jobIdempotencyKey(options);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const lowerFn = filename.toLowerCase();
    const isAudio =
      uploadBlob.type.startsWith("audio/") ||
      lowerFn.endsWith(".mp3") ||
      lowerFn.endsWith(".m4a") ||
      lowerFn.endsWith(".wav") ||
      lowerFn.endsWith(".ogg") ||
      lowerFn.endsWith(".webm");
    const isImage =
      uploadBlob.type.startsWith("image/") ||
      lowerFn.endsWith(".png") ||
      lowerFn.endsWith(".jpg") ||
      lowerFn.endsWith(".jpeg") ||
      lowerFn.endsWith(".webp");
    const timeoutFloor = isAudio ? EXTRACT_TIMEOUT_MS : isImage ? URL_TIMEOUT_FLOOR_MS : undefined;
    const timeoutMs =
      call.timeoutMs ??
      this.copyTimeoutMs ??
      (timeoutFloor ? Math.max(this.timeoutMs, timeoutFloor) : undefined);

    try {
      const receipt = await this.request<ReviewStarted>({
        method: "POST",
        path: "/review/file",
        body: form,
        headers,
        conflictReceipt: "review_id",
        ...transportOf(call),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      return asResult(settled(receipt, false));
    } catch (exc) {
      const reviewId = exc instanceof LenzError ? exc.body?.["review_id"] : undefined;
      if (
        exc instanceof LenzError &&
        exc.statusCode === 409 &&
        exc.code === "idempotency_conflict" &&
        typeof reviewId === "string" &&
        reviewId !== ""
      ) {
        return asResult(conflictReceipt({ review_id: reviewId, status: "queued" }, exc));
      }
      throw exc;
    }
  }

  /**
   * Upload a `.docx`, `.pdf`, image (`.png`, `.jpg`, `.webp`), or audio (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) file to review and wait for completion.
   */
  async reviewFileAndWait(
    file: Blob | ArrayBuffer | Uint8Array,
    options: ReviewFileAndWaitOptions = {},
  ): Promise<Result<ReviewFull>> {
    requireObject(options, "reviewFileAndWait()", "options");
    checkWaitBudget(options.timeoutMs, "reviewFileAndWait()");
    const timeoutMs = options.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    const onUpdate = options.onUpdate ?? options.onProgress;
    const call = resolveCall(this, options, "reviewFileAndWait()", "submitWait");
    const cancelOnAbort = options.cancelOnAbort === true;
    const cancelOnTimeout = options.cancelOnTimeout === true;
    const idempotencyKey = await jobIdempotencyKey(options);

    return asResult(
      await withIdempotencyKey(idempotencyKey, async () => {
        const submitOptions: ReviewFileOptions = {
          filename: options.filename,
          language: options.language,
          visibility: options.visibility,
          escalate: options.escalate,
          verdicts: options.verdicts,
          confidence: options.confidence,
          maxChecks: options.maxChecks,
          max_checks: options.max_checks,
          verifiers: options.verifiers,
          maxAssessments: options.maxAssessments,
          maxVerifications: options.maxVerifications,
          maxCitations: options.maxCitations,
          suggestEdits: options.suggestEdits,
          startPage: options.startPage,
          endPage: options.endPage,
          suppliedSources: options.suppliedSources,
          supplied_sources: options.supplied_sources,
          excludeSources: options.excludeSources,
          exclude_sources: options.exclude_sources,
          idempotency: options.idempotency,
          idempotencyKey,
          signal: options.signal,
          headers: options.headers,
          maxRetries: options.maxRetries,
        };
        const started = await this.reviewFile(file, submitOptions);
        const replayed = wasIdempotentReplayed(started);
        const reviewId = acceptedId("review_id", started.review_id, started);
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        try {
          return await this._cancellingOnAbort(
            cancelOnAbort,
            call,
            "review",
            () => (ended.value ? [] : [reviewId]),
            () =>
              withAbortContext({ reviewId }, () =>
                this._waitJob<ReviewFull>({
                  deadline,
                  path: `/reviews/${reviewId}`,
                  id: ["review_id", reviewId],
                  call,
                  read: (transport) => this._getReview(reviewId, {}, transport),
                  isBody: (body) => isReviewBody(body, reviewId),
                  failed: (review) => new ReviewFailedError(withReviewDefaults(review)),
                  timedOut: (last) => new ReviewTimeoutError(reviewId, last, timeoutMs),
                  onUpdate,
                  ended,
                  idempotentReplayed: replayed,
                }),
              ),
            reviewId,
          );
        } catch (exc) {
          if (cancelOnTimeout && exc instanceof ReviewTimeoutError && !ended.value) {
            try {
              await this.cancelReview(reviewId);
            } catch {
              // Best-effort cancel on timeout
            }
          }
          throw exc;
        }
      }),
    );
  }

  /**
   * Poll an existing review until it reaches a terminal state.
   *
   * Useful when submitting a review via `review()` or `reviewFile()` without
   * waiting, to poll to completion later.
   *
   * @param reviewId The id of the review to wait on.
   * @param options Wait options controlling timeout, callbacks, and abort behavior.
   */
  async waitForReview(
    reviewId: string,
    options: WaitOptions & { onUpdate?: (review: ReviewFull) => void } = {},
  ): Promise<Result<ReviewFull>> {
    const id = requirePathId("waitForReview", "review_id", reviewId);
    requireObject(options, "waitForReview()", "options");
    checkWaitBudget(options.timeoutMs, "waitForReview()");
    const timeoutMs = options.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    const onUpdate =
      options.onUpdate ??
      (options.onProgress
        ? (review: ReviewFull) => {
            (options.onProgress as (task: string, state: unknown) => void)(id, review);
          }
        : undefined);
    const call = resolveCall(this, options, "waitForReview()", "wait");
    const cancelOnAbort = options.cancelOnAbort === true;
    const deadline = Date.now() + timeoutMs;
    const ended = { value: false };

    return asResult(
      await this._cancellingOnAbort(
        cancelOnAbort,
        call,
        "review",
        () => (ended.value ? [] : [id]),
        () =>
          withAbortContext({ reviewId: id }, () =>
            this._waitJob<ReviewFull>({
              deadline,
              path: `/reviews/${id}`,
              id: ["review_id", id],
              call,
              read: (transport) => this._getReview(id, {}, transport),
              isBody: (body) => isReviewBody(body, id),
              failed: (review) => new ReviewFailedError(withReviewDefaults(review)),
              timedOut: (last) => new ReviewTimeoutError(id, last, timeoutMs),
              onUpdate,
              ended,
            }),
          ),
        id,
      ),
    );
  }

  /**
   * Export the annotated document for a completed review.
   *
   * Returns a {@link ReviewExport} containing `data` (bytes), `filename`, `content_type`,
   * `format`, and optional `source`.
   *
   * Throws {@link LenzNotFoundError} (404) if review does not exist,
   * {@link LenzAPIError} (409) if the review is not ready or has nothing to mark,
   * {@link LenzGoneError} (410) if the review has expired.
   */
  async exportReview(
    reviewId: string,
    options: ExportReviewOptions = {},
  ): Promise<Result<ReviewExport>> {
    const id = requirePathId("exportReview", "review_id", reviewId);
    requireObject(options, "exportReview()", "options");
    const { format = "docx", ...reqOpts } = options;
    if (typeof format !== "string" || !format.trim()) {
      throw argumentError("format must be a non-empty string.", "invalid_argument", "format");
    }
    const fmt = format.trim().toLowerCase();
    const call = resolveCall(this, reqOpts, "exportReview()");
    const res = await this.request<{
      data: Uint8Array;
      response: Response;
      headers: Headers;
    }>({
      method: "GET",
      path: `/reviews/${id}/export`,
      query: { format: fmt },
      responseType: "bytes",
      ...transportOf(call),
    });

    const fallbackFilename = `lenz-check-${id}.${fmt}`;
    const cd = res.headers?.get?.("content-disposition") ?? null;
    const filename = parseContentDispositionFilename(cd, fallbackFilename);
    const content_type = (res.headers?.get?.("content-type") || "application/octet-stream")
      .split(";")[0]!
      .trim();
    const rawSource = res.headers?.get?.("x-lenz-export-source")?.trim().toLowerCase() || null;
    const source = rawSource || null;

    const out: ReviewExport = {
      data: res.data,
      filename,
      content_type,
      format: fmt,
      source,
    };
    defineMeta(out, {
      status: res.response.status,
      headers: headersOf(res.response),
    });
    return asResult(out);
  }

  /**
   * The poll loop behind every `*AndWait` of an async job (a review, a
   * citation check), from the moment it was accepted to `deadline`.
   */
  private async _waitJob<T extends { status: string; poll_after_seconds: number | null }>(job: {
    deadline: number;
    /** The path a poll reads, named in the error of an answer that cannot be read. */
    path: string;
    /** The job's id field and value: an unreadable answer naming it with an ended status ends the wait. */
    id: readonly [field: string, value: string];
    /** The call's signals and headers, sent with every poll. */
    call?: Call;
    read: (transport: Partial<SendOptions>) => Promise<unknown>;
    isBody: (body: unknown) => body is T;
    /** Optional lifecycle status accessor (defaults to `current.status`). */
    statusOf?: (current: T) => string;
    /** Optional status extractor for raw/malformed bodies before `isBody` succeeds. */
    rawStatusOf?: (body: unknown) => unknown;
    /** When true, return `current` on `failed` / `cancelled` instead of throwing `failed(current)`. */
    returnOnFailedOrCancelled?: boolean;
    failed: (current: T) => Error;
    timedOut: (last: T | null) => Error;
    onUpdate?: (current: T) => void;
    /** Set once a poll reads the job ended (`cancelOnAbort` then sends no cancel). */
    ended?: { value: boolean };
    /** When set (by `*AndWait`), applied to polled results before `onUpdate` and return. */
    idempotentReplayed?: boolean;
  }): Promise<T> {
    const { deadline } = job;
    const signals = job.call?.signals ?? NO_SIGNALS;
    const optionHeaders = job.call?.headers ?? NO_HEADERS;
    let last: T | null = null;
    let lastJson = "";
    // The error of the last poll, when it could not be read; cleared by any
    // other answer. A timeout carries it as its cause.
    let unreadable: LenzInvalidResponseError | undefined;
    const timedOut = (): Error => {
      const err = job.timedOut(last);
      return err instanceof LenzError ? withUnreadableCause(err, unreadable) : err;
    };
    for (let poll = 0; ; poll++) {
      const budget = deadline - Date.now();
      // The first poll always runs, even when the submit used up the budget,
      // so a timeout can still hand back what the job looks like.
      if (budget <= 0 && poll > 0) throw timedOut();
      let current: T | null = null;
      let statedWaitMs = 0;
      let body: unknown = NOT_READ;
      try {
        // One attempt per poll, bounded by what is left: this loop owns the
        // waits, so a retry ladder inside the request cannot outlive the
        // deadline.
        body = await job.read({
          signals,
          optionHeaders,
          maxRetries: 0,
          // Cut at what is left. A first poll with no budget left (a
          // `timeoutMs` of 0 or less) gets the client's own timeout, so the
          // one read can fill `partial`.
          timeoutMs: poll === 0 && budget <= 0 ? this.timeoutMs : Math.min(this.timeoutMs, budget),
        });
      } catch (exc) {
        // The caller's abort ends the wait; it is never a transient failure.
        rethrowIfCallerAbort(signals, exc);
        // Keep waiting through what a later poll can outlast: a 5xx, a rate
        // limit, and anything that is not a Lenz answer at all (a network
        // drop, a body that stops or does not decode). A Lenz answer that
        // waiting will not change (auth, 404, a purged job) ends the wait.
        if (exc instanceof LenzError && !(exc instanceof LenzAPIError) && !isRateLimit(exc)) {
          throw exc;
        }
        // Anything else that is not a Lenz answer or a transport failure is a
        // programming error (the call's refusal of an id included): waiting
        // does not change it.
        if (!isPollableError(exc)) throw exc;
        unreadable = exc instanceof LenzInvalidResponseError ? exc : undefined;
        // A wait the server stated outranks the poll hint, capped like every
        // other stated wait in this client: a maintenance 503 can state an
        // hour.
        const retryAfter = (exc as { retryAfter?: unknown } | null | undefined)?.retryAfter;
        if (typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter > 0) {
          statedWaitMs = Math.min(retryAfter, MAX_RETRY_AFTER_SLEEP) * 1000;
        }
      }
      if (body !== NOT_READ) {
        // A 2xx that is not this job (an empty body, a proxy's error object,
        // another id, a body missing its lists) is a failed poll, never an
        // update and never `partial`. One that names this job with a status
        // saying it ended is thrown at once: polling again would only spin
        // to a timeout that hides why.
        if (job.isBody(body)) {
          current = body;
          unreadable = undefined;
        } else {
          const named = isPlainObject(body) && body[job.id[0]] === job.id[1];
          const status = job.rawStatusOf
            ? job.rawStatusOf(body)
            : isPlainObject(body)
              ? body["status"]
              : undefined;
          const err = unexpectedAnswer("GET", job.path, body);
          if (named && typeof status === "string" && JOB_ENDED_STATUSES.includes(status)) {
            throw err;
          }
          unreadable = err;
        }
      }
      if (current) {
        if (job.idempotentReplayed !== undefined) {
          setIdempotentReplayed(current, job.idempotentReplayed);
        }
        const currentStatus = job.statusOf ? job.statusOf(current) : current.status;
        if (
          job.ended &&
          (currentStatus === "completed" ||
            currentStatus === "failed" ||
            currentStatus === "cancelled")
        ) {
          job.ended.value = true;
        }
        const json = JSON.stringify(current);
        if (json !== lastJson) {
          lastJson = json;
          last = current;
          if (job.onUpdate) {
            try {
              job.onUpdate(current);
            } catch {
              // A caller's bug must not end the wait.
            }
          }
        }
        // The callback may have aborted: the abort wins over the job's own
        // result, terminal or not.
        throwIfAborted(signals);
        if (currentStatus === "completed") return current;
        // `cancelled` (API version 2026-10-11) is the original shape's `failed`
        // with failure class `cancelled`: the same error.
        if (currentStatus === "failed" || currentStatus === "cancelled") {
          if (job.returnOnFailedOrCancelled) return current;
          throw job.failed(current);
        }
      }
      // An abort that comes with the deadline is an abort, not a timeout.
      throwIfAborted(signals);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timedOut();
      await sleep(
        Math.min(Math.max(reviewPollMs(current ?? last), statedWaitMs), remaining),
        signals,
      );
    }
  }

  // ── Headline ergonomic ──

  /**
   * Submit + poll until the pipeline terminates. Returns the completed
   * Verification, or throws LenzNeedsInputError / LenzPipelineError /
   * LenzTimeoutError. By default sends an auto-generated Idempotency-Key
   * so a network retry on submit doesn't spawn a duplicate task.
   *
   * `opts` takes `timeoutMs` (started after the submit) and `onProgress`,
   * as `wait` does. The same fields inside `input` still work (deprecated);
   * `opts` wins field by field. `opts.signal` and `opts.headers` apply to the
   * submit and every poll; `opts.maxRetries` to the submit only.
   */
  async verifyAndWait(
    input: VerifyAndWaitInput,
    opts: VerifyAndWaitOptions = {},
  ): Promise<Verification> {
    requireObject(input, "verifyAndWait()", "input");
    requireObject(opts, "verifyAndWait()", "options");
    const { timeoutMs, onProgress } = waitOptions(input, opts, "verifyAndWait()");
    verifyText(input);
    const call = resolveCall(this, opts, "verifyAndWait()", "submitWait");
    const cancelOnAbort = opts.cancelOnAbort === true;
    const idempotencyKey = await callIdempotencyKey(input);
    return withIdempotencyKey(idempotencyKey, async () => {
      const accepted = await this.submit(input, idempotencyKey, transportOf(call));
      const replayed = wasIdempotentReplayed(accepted);
      acceptedId("task_id", accepted.task_id, accepted);
      this.log("info", `[lenz-io] Submitted task: ${accepted.task_id}`);
      // This call owns the cancel: the wait below is not handed the flag,
      // only a set to record what it saw end.
      const waitOpts: WaitOptions = { timeoutMs, onProgress, ...ownOptions(call) };
      const ended = new Set<string>();
      if (cancelOnAbort) NESTED_WAIT_ENDED.set(waitOpts, ended);
      const verification = await this._cancellingOnAbort(
        cancelOnAbort,
        call,
        "task",
        () => (ended.has(accepted.task_id) ? [] : [accepted.task_id]),
        () =>
          withAbortContext({ taskId: accepted.task_id }, () => {
            const waiting = this.wait(accepted, waitOpts);
            // The SDK's own wait honours the signal, and records what it saw
            // end before it throws. An override may not, so it is raced.
            return this.wait === Lenz.prototype.wait ? waiting : raceAbort(waiting, call.signals);
          }),
      );
      return setIdempotentReplayed(verification, replayed);
    });
  }

  /**
   * Block on an already-submitted task until it terminates, then return its
   * `Verification`. `task` is a `task_id` string OR the `TaskAccepted` returned
   * by `verify` / `select` — so `client.wait(await client.verify({claim}))`
   * reads naturally. Throws for an empty id, `LenzNeedsInputError` /
   * `LenzPipelineError` on terminal non-success (a task cancelled elsewhere
   * too, with `failureClass` `"cancelled"`), `LenzGoneError` when the
   * verification was removed under its account's retention period, and
   * `LenzTimeoutError` on deadline. `opts.signal` stops it with
   * `LenzAbortError` (carrying the `taskId`); `opts.headers` go on every poll.
   */
  async wait(task: string | TaskAccepted, opts: WaitOptions = {}): Promise<Verification> {
    const taskId =
      typeof task === "string"
        ? task
        : task !== null && typeof task === "object"
          ? task.task_id
          : (task as unknown as string);
    if (!taskId) {
      throw argumentError(
        "wait() requires a non-empty task_id (got an empty TaskAccepted.task_id).",
        "invalid_id",
        "taskId",
      );
    }
    requirePathId("wait", "task_id", taskId);
    requireObject(opts, "wait()", "options");
    checkWaitBudget(opts.timeoutMs, "wait()");
    const timeoutMs = opts.timeoutMs ?? WAIT_DEFAULT_TIMEOUT_MS;
    const onProgress = opts.onProgress;
    // With `cancelOnAbort` the task is known before anything is sent, so a
    // signal that has already fired still cancels it (and the abort carries
    // its id); without, such a call throws at once and sends nothing.
    const call = resolveCall(this, opts, "wait()", "wait", false);
    const cancelOnAbort = opts.cancelOnAbort === true;
    if (!cancelOnAbort) throwIfAborted(call.signals);
    const ended = (opts && NESTED_WAIT_ENDED.get(opts)) ?? new Set<string>();
    const { terminal, timedOut, gone, permanent, unreadable } = await this._cancellingOnAbort(
      cancelOnAbort,
      call,
      "task",
      () => (ended.has(taskId) ? [] : [taskId]),
      () =>
        withAbortContext({ taskId }, () => {
          throwIfAborted(call.signals);
          return this._pollToTerminal([taskId], timeoutMs, onProgress, call, ended);
        }),
    );
    const goneErr = gone.get(taskId);
    if (goneErr) throw goneErr;
    const stopped = permanent.get(taskId);
    if (stopped) throw stopped;
    if (timedOut.has(taskId)) {
      const err = new LenzTimeoutError({
        message: `wait timed out after ${timeoutMs}ms`,
        cause: "Pipeline still running server-side.",
        fix: `Resume via client.getStatus('${taskId}') later.`,
        docUrl: "https://lenz.io/docs/verify#timeout",
      });
      err.taskId = taskId;
      throw withUnreadableCause(err, unreadable.get(taskId));
    }
    return this._verificationFromTerminal(terminal.get(taskId)!, taskId);
  }

  /**
   * Submit a batch and poll every item to a terminal state. Returns one
   * `BatchItemResult` per task the batch accepted, in input order. Never throws
   * on a per-item outcome — a claim that fails, pauses, or times out becomes a
   * `BatchItemResult` with the matching `status`. A claim removed under the
   * account's retention period reads `"failed"` with no `status_detail`, and
   * so does a claim whose poll answered an error waiting will not change for
   * it (404, or an answer in another API version); the other claims keep
   * being polled. A 401 or 403 is about the key, not one claim: it throws
   * {@link LenzAuthError} from the wait, as do transport/auth errors on the
   * initial submit. Polls go through `getStatus` and none runs past the
   * deadline.
   *
   * `opts` takes `timeoutMs` (started after the submit) and `onProgress`,
   * as `wait` does. The same fields inside `input` still work (deprecated);
   * `opts` wins field by field. `opts.signal` and `opts.headers` apply to the
   * submit and every poll; `opts.maxRetries` to the submit only. An abort
   * after the receipt carries the `batchId` and every accepted `taskIds`.
   */
  async verifyBatchAndWait(
    input: VerifyBatchAndWaitInput,
    opts: VerifyAndWaitOptions = {},
  ): Promise<BatchItemResult[]> {
    requireObject(input, "verifyBatchAndWait()", "input");
    requireObject(opts, "verifyBatchAndWait()", "options");
    checkBatchItems(input);
    const { timeoutMs, onProgress } = waitOptions(input, opts, "verifyBatchAndWait()");
    const call = resolveCall(this, opts, "verifyBatchAndWait()", "submitWait");
    const cancelOnAbort = opts.cancelOnAbort === true;
    const idempotencyKey = await callIdempotencyKey(input);
    return withIdempotencyKey(idempotencyKey, () =>
      this._verifyBatchAndWait(input, idempotencyKey, timeoutMs, onProgress, call, cancelOnAbort),
    );
  }

  private async _verifyBatchAndWait(
    input: VerifyBatchAndWaitInput,
    idempotencyKey: string | undefined,
    timeoutMs: number,
    onProgress: OnProgress | undefined,
    call: Call,
    cancelOnAbort = false,
  ): Promise<BatchItemResult[]> {
    // Through the public verifyBatch, as 2.x did, so an override (a subclass,
    // a test double) is used. The call's key rides in the input, so the
    // override and the default both send the key this call reports; with
    // the opt-out there is none and the input goes as given. The call's own
    // options go as a second argument only when it has any (a 2.21 override
    // sees the call it always saw), and the submit is raced against the
    // signal in case an override ignores it.
    const batchInput = idempotencyKey === undefined ? input : { ...input, idempotencyKey };
    const submitOptions: RequestOptions = ownOptions(call);
    if (call.maxRetries !== undefined) submitOptions.maxRetries = call.maxRetries;
    const accepted = await raceAbort(
      Object.keys(submitOptions).length > 0
        ? this.verifyBatch(batchInput, submitOptions)
        : this.verifyBatch(batchInput),
      call.signals,
    );
    if (!Array.isArray(accepted.items) || !accepted.items.every(isPlainObject)) {
      throw wrongType(accepted, "POST", "/verify/batch", "items");
    }
    for (const it of accepted.items) acceptedId("task_id", it.task_id, accepted);
    const ids = accepted.items.map((it) => it.task_id).filter((id): id is string => Boolean(id));
    // Each accepted task not yet seen to end is cancelled on an abort.
    const ended = new Set<string>();
    const { terminal, timedOut, gone, permanent } = await this._cancellingOnAbort(
      cancelOnAbort,
      call,
      "task",
      () => ids.filter((id) => !ended.has(id)),
      () =>
        withAbortContext({ batchId: accepted.batch_id, taskIds: ids }, () =>
          this._pollToTerminal(ids, timeoutMs, onProgress, call, ended),
        ),
    );

    // Each result's claim, and its 2.x `claim_text` unless the client was
    // made with `legacyAliases: false`.
    const legacy = aliasesOn(this);
    const names = (
      it: BatchAccepted["items"][number],
    ): Pick<BatchItemResult, "claim" | "claim_text"> =>
      legacy
        ? { claim: it.claim ?? it.claim_text, claim_text: it.claim_text ?? it.claim }
        : { claim: it.claim };
    return accepted.items.map((it): BatchItemResult => {
      // Removed under the account's retention period, or a poll answered an
      // error polling again will not change (401, 403, 404): final, with no
      // result.
      const ended = gone.get(it.task_id) ?? permanent.get(it.task_id);
      if (ended !== undefined) {
        // A completed poll with no result keeps that poll as its status_detail.
        const poll = ENDED_UNREADABLE.get(ended);
        return withRowError(
          {
            task_id: it.task_id,
            ...names(it),
            status: "failed",
            ...(poll !== undefined
              ? { status_detail: aliased(this, normalizeTaskStatus, poll as TaskStatus) }
              : {}),
          },
          ended,
        );
      }
      const status = terminal.get(it.task_id);
      if (!it.task_id || timedOut.has(it.task_id) || !status) {
        return {
          task_id: it.task_id,
          ...names(it),
          status: "timeout",
        };
      }
      // A completed status whose result is not an object cannot be read: that
      // row fails (its `status_detail` is the poll as received); the others stand.
      if (status.status === "completed" && isPlainObject(status.result)) {
        return {
          task_id: it.task_id,
          ...names(it),
          status: "completed",
          verification: keepRaw(status, status.result, "result"),
          status_detail: status,
        };
      }
      if (status.status === "needs_input") {
        return {
          task_id: it.task_id,
          ...names(it),
          status: "needs_input",
          status_detail: status,
        };
      }
      // failed, or completed-without-result (treated as failed). The latter
      // ended but cannot be read: its row's `error` says so.
      const row: BatchItemResult = {
        task_id: it.task_id,
        ...names(it),
        status: "failed",
        status_detail: status,
      };
      if (status.status === "completed") {
        return withRowError(
          row,
          status.result === undefined || status.result === null
            ? noResult(status)
            : wrongType(status, "GET", `/verify/status/${it.task_id}`, "result"),
        );
      }
      // Failed or cancelled with a failure block of the wrong type: that
      // row's error says it could not be read.
      return badFailureBlock(status)
        ? withRowError(row, wrongType(status, "GET", `/verify/status/${it.task_id}`, "failure"))
        : row;
    });
  }

  // ── poll engine (shared by wait + verifyBatchAndWait) ──

  /**
   * Round-robin poll `taskIds` until each reaches a terminal state or the
   * deadline elapses. Returns `{terminal, timedOut, gone, permanent}`; a
   * timed-out task has no `TaskStatus` (`"timeout"` is client-side, never a
   * wire status), a task whose poll threw {@link LenzGoneError} (removed under
   * its account's retention period) is in `gone`, and one whose poll answered
   * 404 or another API version is in `permanent`: final, never polled again.
   * A 401/403 throws (it is the key's, not the task's). Any other poll error
   * keeps the task pending.
   *
   * Each round polls every still-pending id once through `getStatus` (via
   * `Promise.allSettled`, so one poll's transport failure doesn't abort the
   * batch — that id stays pending and retries next round). Every poll ends by
   * the deadline; once the deadline is spent no poll is made and the pending
   * ids time out. Backoff reuses the existing 2/4/8/8…ms sequence.
   */
  private async _pollToTerminal(
    taskIds: string[],
    timeoutMs: number,
    onProgress: OnProgress | undefined,
    call: Call,
    /** Filled with every task seen to end (terminal, gone or not there), even on a throw. */
    ended?: Set<string>,
  ): Promise<{
    terminal: Map<string, TaskStatus>;
    timedOut: Set<string>;
    gone: Map<string, LenzGoneError>;
    permanent: Map<string, LenzError>;
    /** Per task still pending at the deadline, the error of its last poll when that poll could not be read. */
    unreadable: Map<string, LenzInvalidResponseError>;
  }> {
    let pending = [...taskIds];
    const unreadable = new Map<string, LenzInvalidResponseError>();
    const terminal = new Map<string, TaskStatus>();
    const timedOut = new Set<string>();
    // A 410 is final: the run finished and its account's retention period has
    // since removed it. Polling again would only spin to the deadline.
    const gone = new Map<string, LenzGoneError>();
    // An answer polling again cannot change: the key is refused (401/403) or
    // the task is not there (404). Final for that task.
    const permanent = new Map<string, LenzError>();
    const deadline = Date.now() + timeoutMs;
    let backoffIdx = 0;
    /** Adds to `ended` the tasks of `pending` a round's results show ended. */
    const recordEnded = (results: PromiseSettledResult<TaskStatus>[]): void => {
      if (!ended) return;
      results.forEach((res, i) => {
        const done =
          res.status === "fulfilled"
            ? ENDED_TASK_STATUSES.has(res.value.status)
            : // Removed after it finished, or not there. A poll answered in
              // another API version says nothing about the run: it stays
              // eligible.
              // A run that completed with no result has ended too.
              res.reason instanceof LenzGoneError ||
              res.reason instanceof LenzNotFoundError ||
              ENDED_UNREADABLE.has(res.reason as object);
        if (done) ended.add(pending[i]!);
      });
    };
    for (let round = 0; pending.length > 0; round++) {
      const remaining = deadline - Date.now();
      // The budget is spent: no poll past the deadline. Only a wait given no
      // budget at all (timeoutMs <= 0) still looks once, bounded by the
      // client's own timeout, as 2.x did.
      if (remaining <= 0 && (round > 0 || timeoutMs > 0)) {
        throwIfAborted(call.signals);
        pending.forEach((id) => timedOut.add(id));
        break;
      }
      const transport =
        remaining > 0
          ? { timeoutMs: Math.min(this.timeoutMs, remaining), deadlineAt: deadline }
          : { timeoutMs: this.timeoutMs };
      // Each poll is classified as it settles: a fatal answer (an id the call
      // refused, a refused key, a programming error) ends the wait at once,
      // and the round's own signal stops the polls still running.
      const roundCtl = new AbortController();
      // The round's signal follows the wait's own (with its reason), and is
      // released when the round ends.
      const own = call.own.signal;
      const follow = () => roundCtl.abort(own?.reason);
      if (own?.aborted) follow();
      else own?.addEventListener("abort", follow, { once: true });
      let onFatal: (exc: unknown) => void = () => {};
      const fatal = new Promise<never>((_res, rej) => {
        onFatal = rej;
      });
      fatal.catch(() => {});
      const polls = pending.map((id) =>
        this._pollThroughGetStatus(id, transport, call, roundCtl.signal).catch((exc: unknown) => {
          if (isFatalPollError(exc)) onFatal(exc);
          throw exc;
        }),
      );
      const all = Promise.allSettled(polls);
      let settled: PromiseSettledResult<TaskStatus>[];
      try {
        settled = await Promise.race([all, fatal]);
      } catch (exc) {
        roundCtl.abort();
        // What the round saw end counts even when a fatal answer ends it.
        recordEnded(await all);
        // The caller's abort, if it came first, still wins.
        throwIfAborted(call.signals);
        throw exc;
      } finally {
        own?.removeEventListener("abort", follow);
      }
      // What this round saw end, recorded before an abort can be thrown, so
      // `cancelOnAbort` does not cancel a run that already finished.
      recordEnded(settled);
      // The caller's abort, before any rejection is classified: never a
      // pending poll to try again.
      if (firedSignal(call.signals)) {
        const aborted = settled.find(
          (res): res is PromiseRejectedResult =>
            res.status === "rejected" && res.reason instanceof LenzAbortError,
        );
        if (aborted) throw aborted.reason;
        throwIfAborted(call.signals);
      }
      const stillPending: string[] = [];
      let serverHintMs: number | undefined;
      settled.forEach((res, i) => {
        const id = pending[i]!;
        if (res.status === "fulfilled") {
          const s = res.value;
          // A `completed` status whose `result` is not an object is ended
          // too: polling again would only spin to a timeout that hides why.
          // It is terminal here; `wait` throws LenzInvalidResponseError for
          // it, and a batch wait's row for it is "failed".
          if (typeof s.status !== "string") {
            // No status to read: polled again, like a 5xx; the deadline's
            // error says so if it was the last poll.
            unreadable.set(id, wrongType(s, "GET", `/verify/status/${id}`, "status"));
            stillPending.push(id);
            return;
          }
          unreadable.delete(id);
          if (
            s.status === "completed" ||
            s.status === "needs_input" ||
            s.status === "failed" ||
            s.status === "cancelled"
          ) {
            terminal.set(id, s);
          } else {
            stillPending.push(id);
            const hint = pollHintMs(s.progress);
            // The shortest hint wins: with a batch in flight, waiting the
            // longest one would starve the fastest claim.
            if (hint !== undefined && (serverHintMs === undefined || hint < serverHintMs)) {
              serverHintMs = hint;
            }
            if (onProgress) {
              try {
                // A shallow copy — a caller must not be able to mutate our state.
                onProgress(id, { ...(s.progress ?? { step: "" }) });
              } catch {
                // A caller's bug is not ours to raise, and it must not kill
                // the poll. Swallowed with no console output: there is no
                // established logger here, and inventing one is worse than
                // silence for a library.
              }
            }
          }
        } else if (isArgumentError(res.reason)) {
          // The call's own refusal of an id: waiting does not change it.
          throw res.reason;
        } else if (res.reason instanceof LenzGoneError) {
          gone.set(id, res.reason);
        } else if (res.reason instanceof LenzAuthError) {
          // The key is refused: no item of this wait can be read with it.
          throw res.reason;
        } else if (
          res.reason instanceof LenzApiVersionError ||
          res.reason instanceof LenzNotFoundError ||
          ENDED_UNREADABLE.has(res.reason as object)
        ) {
          // This task's answer, which polling again will not change: another
          // API version, no such task, or a run that completed with no result
          // (getStatus throws for it). Final for this task only.
          permanent.set(id, res.reason);
        } else if (!isPollableError(res.reason)) {
          // Not a Lenz answer or a transport failure: a programming error (an
          // override's bug), which waiting does not change.
          throw res.reason;
        } else {
          // Poll errored this round (after _request exhausted its retries) —
          // keep pending and retry next round rather than aborting the batch.
          if (res.reason instanceof LenzInvalidResponseError) unreadable.set(id, res.reason);
          else unreadable.delete(id);
          stillPending.push(id);
        }
      });
      pending = stillPending;
      // A callback may have aborted: that is the abort, whatever this round
      // read (a finished item, the deadline).
      throwIfAborted(call.signals);
      if (pending.length === 0) break;
      const left = deadline - Date.now();
      if (left <= 0) {
        pending.forEach((id) => timedOut.add(id));
        break;
      }
      await sleep(
        serverHintMs === undefined
          ? pollSleepMs(backoffIdx, left)
          : Math.min(serverHintMs, Math.max(0, left)),
        call.signals,
      );
      backoffIdx += 1;
    }
    for (const id of [...unreadable.keys()]) if (!timedOut.has(id)) unreadable.delete(id);
    return { terminal, timedOut, gone, permanent, unreadable };
  }

  /**
   * One poll, made through the public `getStatus` (so a subclass's or a test
   * double's override is honoured) with the wait's budget, and cut at the
   * wait's deadline even when an override ignores that budget: a poll that
   * has not answered by then counts as no answer.
   */
  private async _pollThroughGetStatus(
    taskId: string,
    budget: { timeoutMs: number; deadlineAt?: number },
    call: Call,
    roundSignal: AbortSignal,
  ): Promise<TaskStatus> {
    // The wait's own headers: getStatus adds the copy's itself. An override
    // that ignores the signal still stops at it (the race). One race, so the
    // listeners go when any of them wins, the deadline included (an override
    // that never settles keeps none).
    // The round's signal goes as the poll's own `signal`: a public field an
    // override can copy along. It fires with the wait's own signal (same
    // reason) and when the round ends on a fatal answer.
    const options: GetStatusOptions = { ...budget, ...ownOptions(call), signal: roundSignal };
    const poll = this.getStatus(taskId, options);
    const signals = [...call.signals, roundSignal];
    const deadlineAt = budget.deadlineAt;
    if (deadlineAt === undefined) return raceAbort(poll, signals);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cutoff = new Promise<never>((_res, rej) => {
      timer = setTimeout(
        () =>
          rej(
            new LenzRequestTimeoutError({
              message: `GET /verify/status/${taskId} did not answer by the wait's deadline`,
            }),
          ),
        Math.max(0, deadlineAt - Date.now()),
      );
    });
    try {
      return await raceAbort(poll, signals, [cutoff]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Map a terminal `TaskStatus` to a `Verification` or throw the matching typed
   * error. Shared by `wait` (and thus `verifyAndWait`).
   */
  private _verificationFromTerminal(polled: TaskStatus, taskId: string): Verification {
    // A run that ended without a verdict is read from its failure block: one
    // of the wrong type cannot be read, so it is a bad answer, at once.
    // Read only where the run ended without a verdict (as a batch wait reads
    // it): a completed or paused run's verdict or claims are never lost to it.
    if ((polled.status === "failed" || polled.status === "cancelled") && badFailureBlock(polled)) {
      throw wrongType(polled, "GET", `/verify/status/${taskId}`, "failure");
    }
    // Errors are the same either way: their fields are read with the 2.x
    // names; a needs-input error's payload is the poll as returned.
    const status = normalizeTaskStatus(polled) as TaskStatus;
    if (status.status === "completed") {
      // No `result` at all: getStatus throws for it itself, so this is reached
      // only through a getStatus override; the same error either way.
      if (polled.result === undefined || polled.result === null) throw noResult(polled);
      // The wait reaches here only on a terminal status; a `completed` one
      // whose `result` is not an object ends here (a batch wait reads it as
      // that row's failure instead).
      if (!isPlainObject(polled.result)) {
        throw wrongType(polled, "GET", `/verify/status/${taskId}`, "result");
      }
      // `raw` is the verification as the final poll sent it.
      return keepRaw(polled, polled.result, "result");
    }
    if (status.status === "needs_input") {
      const err = new LenzNeedsInputError({
        message: `Pipeline paused: ${status.reason ?? "needs input"}`,
        cause: "The verification needs caller input to proceed.",
        fix: "Inspect the payload, then call client.select(taskId, { texts: [...] }) with the chosen claim(s).",
        docUrl: "https://lenz.io/docs/verify#needs-input",
      });
      err.taskId = taskId;
      err.kind = status.reason ?? "";
      err.payload = polled as unknown as Record<string, unknown>;
      err.hint = status.hint ?? "";
      throw err;
    }
    if (status.status === "cancelled") {
      // Cancelled elsewhere: the original shape's `failed` with failure class
      // `cancelled`, so the same error, with what that shape said.
      const cancelled = new LenzPipelineError({
        message: `Pipeline failed: ${CANCELLED_SENTENCE}`,
        cause: CANCELLED_SENTENCE,
        fix: "Retry with a different claim, or check status.error for the diagnostic.",
        docUrl: "https://lenz.io/docs/errors",
      });
      cancelled.taskId = taskId;
      cancelled.failureReason = "cancelled";
      cancelled.failureClass = "cancelled";
      cancelled.retryable = false;
      cancelled.hint = "";
      throw cancelled;
    }
    // failed. `getStatus` fills `error` from `failure.detail` on the newer
    // response shape; the other fields are older fallbacks.
    const detail =
      status.error ||
      status.failure?.detail ||
      status.failure_detail ||
      status.failure_reason ||
      "unknown";
    const err = new LenzPipelineError({
      message: `Pipeline failed: ${detail}`,
      cause: detail,
      fix: status.retryable
        ? "Transient provider outage — retry the same request after a short wait."
        : "Retry with a different claim, or check status.error for the diagnostic.",
      docUrl: "https://lenz.io/docs/errors",
    });
    err.taskId = taskId;
    err.failureReason = status.failure_reason ?? "";
    err.failureClass = status.failure_class ?? "";
    err.retryable = typeof status.retryable === "boolean" ? status.retryable : null;
    err.hint = status.hint ?? "";
    throw err;
  }

  // ── internal helpers ──

  private async submit(
    input: VerifyInput,
    idempotencyKey: string | undefined,
    transport: Partial<SendOptions> = {},
  ): Promise<TaskAccepted> {
    const body: Record<string, unknown> = {
      // `claim` is the documented name; `text` the alias. The wire key stays
      // `text`, which every server version accepts.
      text: claimText(input),
    };
    // Omitted when unset or empty (the server reads that as no source page),
    // so a body carries only what was given.
    if (input.sourceUrl) body.source_url = input.sourceUrl;
    // Omitted when unset, never sent as "": an omitted webhook_url means the
    // key's default URL.
    if (sendsWebhookUrl(input.webhookUrl)) body.webhook_url = input.webhookUrl;
    // Omit-when-empty so existing English callers keep byte-identical
    // request bodies (no extra "language": "" key on the wire).
    if (input.language) body.language = input.language;
    // Omit-when-empty: the server defaults to "private".
    if (input.visibility) body.visibility = input.visibility;
    // Omit-when-empty: the server defaults to "standard".
    if (input.depth) body.depth = input.depth;
    const suppliedSources = resolveSuppliedSources(
      input as unknown as Record<string, unknown>,
      "verify()",
    );
    if (suppliedSources !== undefined) {
      body.supplied_sources = suppliedSources;
    }
    // One key per call, reused across its own retries, so a network retry
    // does not start (and charge for) a second verification.
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    return this.request<TaskAccepted>({
      method: "POST",
      path: "/verify",
      json: body,
      headers,
      ...transport,
    });
  }

  /**
   * A line to the caller's logger, if any. A logger that throws, or whose
   * method returns a promise that rejects, is ignored.
   */
  private log(level: keyof LenzLogger, message: string): void {
    try {
      const out: unknown = this.logger?.[level]?.(message);
      // An async logger's rejection must not surface as an unhandled one.
      if (out !== null && (typeof out === "object" || typeof out === "function")) {
        const then = (out as { then?: unknown }).then;
        if (typeof then === "function") {
          (then as (ok: unknown, fail: (e: unknown) => void) => unknown).call(
            out,
            undefined,
            () => {},
          );
        }
      }
    } catch {
      // A logger's bug must never break the call.
    }
  }

  /**
   * `cancelOnAbort`: runs `run`, and when it throws because the caller's
   * signal fired, cancels the runs `live()` names before throwing the same
   * error. Only the outermost wait owns this: the waits it calls are never
   * handed the flag, so a run is cancelled once.
   */
  private async _cancellingOnAbort<T>(
    enabled: boolean,
    call: Call,
    kind: AbortCancelKind,
    live: () => readonly string[],
    run: () => Promise<T>,
    runId?: string,
  ): Promise<T> {
    if (!enabled) return run();
    try {
      return await run();
    } catch (exc) {
      // Only the caller's abort: the wait's own deadline throws a timeout
      // error, which never cancels.
      if (exc instanceof LenzAbortError && firedSignal(call.signals)) {
        await this._cancelAfterAbort(kind, live(), call, runId);
      }
      throw exc;
    }
  }

  /**
   * Sends the cancel of each distinct id, concurrently, one attempt each,
   * inside one `ABORT_CANCEL_BUDGET`. Never throws: a cancel that fails or
   * finds the run ended is a `warn` line with the id, and the rest go on.
   * The call's signals are dead by now, so the cancels carry only the
   * budget's (and the call's headers).
   */
  private async _cancelAfterAbort(
    kind: AbortCancelKind,
    ids: readonly string[],
    call: Call,
    runId?: string,
  ): Promise<void> {
    const distinct = [...new Set(ids.filter((id) => typeof id === "string" && id !== ""))];
    if (distinct.length === 0) return;
    const budget = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const spent = new Promise<never>((_res, rej) => {
      timer = setTimeout(() => {
        rej(new CancelBudgetSpent());
        budget.abort();
      }, ABORT_CANCEL_BUDGET);
    });
    spent.catch(() => {});
    const transport: Partial<SendOptions> = {
      signals: [budget.signal],
      optionHeaders: call.headers,
      maxRetries: 0,
      timeoutMs: ABORT_CANCEL_BUDGET,
      deadlineAt: Date.now() + ABORT_CANCEL_BUDGET,
    };
    const one = async (id: string): Promise<void> => {
      try {
        // Raced, so a fetch that ignores its signal still ends at the budget.
        const ended = await Promise.race([this._cancelOne(kind, id, transport, runId), spent]);
        if (ended !== null) {
          this.log(
            "warn",
            `[lenz-io] cancelOnAbort: ${kind} ${id} was not cancelled: ` +
              (ended === "completed"
                ? "the run had already finished (status: completed); it is billed as a completed run."
                : `the run had already ended (status: ${ended}).`),
          );
        }
      } catch (exc) {
        this.log(
          "warn",
          `[lenz-io] cancelOnAbort: could not cancel ${kind} ${id} (${cancelFailure(exc)}); ` +
            "it may still run and be charged.",
        );
      }
    };
    try {
      await Promise.all(distinct.map(one));
    } finally {
      clearTimeout(timer);
      budget.abort();
    }
  }

  /**
   * One cancel: `null` when the run is cancelled, else the status it ended
   * with. Deliberately through the private helpers, not the public `cancel`,
   * `cancelReview` and `cancelCitecheck`: the cleanup after an abort must not
   * depend on methods a subclass may override (and a copy's dead signal
   * would refuse them at entry).
   */
  private async _cancelOne(
    kind: AbortCancelKind,
    id: string,
    transport: Partial<SendOptions>,
    runId?: string,
  ): Promise<string | null> {
    if (kind === "task") {
      const out = await this._cancelTask(id, transport);
      return out.cancelled ? null : String(out.status);
    }
    if (kind === "review") {
      const out = await this._cancelReview(id, transport, runId);
      const isContinuation = runId !== undefined && runId !== id;
      const status = isContinuation ? (out.continuation?.status ?? out.status) : out.status;
      return status === "cancelled" ? null : String(status);
    }
    const out =
      kind === "check"
        ? await this._cancelCheck(id, transport)
        : await this._cancelCitecheck(id, transport);
    return out.status === "cancelled" ? null : String(out.status);
  }

  /** Internal: dispatch an HTTP call with auth + retry. Public so the
   *  namespace classes can use it; not part of the documented surface. */
  async request<T>(opts: SendOptions): Promise<T> {
    try {
      return await this._send<T>(opts);
    } catch (exc) {
      // Every error of a keyed call carries its key: the one safe resend.
      stampIdempotencyKey(exc, idempotencyKeyIn(opts.headers));
      throw exc;
    }
  }

  private async _send<T>(opts: SendOptions): Promise<T> {
    const idempotencyKey = idempotencyKeyIn(opts.headers);
    const signals = opts.signals ?? NO_SIGNALS;
    const authRequired = opts.authRequired !== false;
    if (authRequired && !this.apiKey) {
      throw new LenzMissingKeyError({
        message: "API key required",
        cause: "This method requires authentication; no API key was provided.",
        fix: "Pass apiKey to new Lenz(), set LENZ_API_KEY env var, or get one at https://lenz.io/api-credentials.",
        docUrl: "https://lenz.io/docs/auth",
      });
    }

    const url = new URL(`${this.baseUrl}${opts.path}`);
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (Array.isArray(v)) {
          for (const item of v) {
            if (item !== undefined && item !== "" && item !== null) {
              url.searchParams.append(k, String(item));
            }
          }
        } else if (v !== undefined && v !== "" && v !== null) {
          url.searchParams.set(k, String(v));
        }
      }
    }

    // The request options' headers go after the defaults, replacing one in
    // any casing, and before the method's own (which keep today's spread).
    const optionHeaders = opts.optionHeaders ?? NO_HEADERS;
    const optionNames = new Set(optionHeaders.map(([name]) => name.toLowerCase()));
    const defaults: Record<string, string> = {};
    if (!optionNames.has("user-agent")) defaults["User-Agent"] = `lenz-io-node/${SDK_VERSION}`;
    if (!optionNames.has("accept")) {
      defaults["Accept"] =
        opts.responseType === "bytes"
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document, */*"
          : "application/json";
    }
    for (const [name, value] of optionHeaders) defaults[name] = value;
    const headers: Record<string, string> = {
      ...defaults,
      ...(opts.headers ?? {}),
    };
    // The version is this release's, whatever a call's own headers say: set
    // last, over any casing of the name, so a stale value cannot ride along.
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "x-lenz-api-version") delete headers[name];
    }
    headers["X-Lenz-API-Version"] = API_VERSION;
    if (this.apiKey && (authRequired || opts.authOptional)) {
      headers["Authorization"] = `Bearer ${this.apiKey}`;
    }
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const maxRetries = opts.maxRetries ?? this.maxRetries;
    let lastErr: unknown = undefined;
    const deadlineAt = opts.deadlineAt;
    /** A retry sleep is taken only when it ends before the deadline. */
    const fits = (ms: number): boolean => deadlineAt === undefined || Date.now() + ms < deadlineAt;

    /**
     * One attempt: its answer, or the sleep before the next one. The caller's
     * signals are linked to the attempt's controller until it ends.
     */
    const once = async (
      attempt: number,
    ): Promise<{ done: true; value: T } | { done: false; pauseMs: number }> => {
      const controller = new AbortController();
      let attemptMs = opts.timeoutMs ?? this.timeoutMs;
      if (deadlineAt !== undefined)
        attemptMs = Math.max(0, Math.min(attemptMs, deadlineAt - Date.now()));
      const timer = setTimeout(() => controller.abort(), attemptMs);
      const link = linkSignals(signals, controller);
      try {
        let response: Response;
        try {
          response = await this.fetchImpl(url.toString(), {
            method: opts.method,
            headers,
            body: (opts.body !== undefined
              ? opts.body
              : opts.json !== undefined
                ? jsonBody(opts.json)
                : undefined) as any,
            signal: controller.signal,
            // The API never redirects: a redirect is something in between,
            // reported (below), never followed with the key on it.
            redirect: "manual",
          });
        } catch (exc) {
          lastErr = exc;
          clearTimeout(timer);
          // The caller's abort is never retried, and never a request timeout.
          rethrowIfCallerAbort(signals);
          const timedOut = controller.signal.aborted;
          if (attempt >= maxRetries || !fits(retrySleepMs(attempt))) {
            const attempts = `${attempt + 1} attempt${attempt === 0 ? "" : "s"}`;
            if (timedOut) {
              throw new LenzRequestTimeoutError(
                {
                  message: `${opts.method} ${opts.path} timed out after ${attemptMs}ms (${attempts}).`,
                  cause: String(exc),
                  fix:
                    (idempotencyKey
                      ? "The request may have reached the server: resend it with the same key " +
                        "(idempotencyKey: err.idempotencyKey) so it cannot run twice; a new call " +
                        "without it mints a new key and can. "
                      : "Retry. ") +
                    "If it persists, raise timeoutMs or check the network between you and baseUrl.",
                  docUrl: "https://lenz.io/docs/errors",
                },
                { cause: exc },
              );
            }
            throw new LenzConnectionError(
              {
                message: `${opts.method} ${opts.path} failed after ${attempt + 1} attempts: ${String(exc)}`,
                cause: String(exc),
                fix: "Check your network connection; verify baseUrl is reachable.",
                docUrl: "https://lenz.io/docs/errors",
              },
              { cause: exc },
            );
          }
          this.log(
            "debug",
            `[lenz-io] Retrying ${opts.method} ${opts.path} after ${timedOut ? "a timeout" : "a network error"} in ${retrySleepMs(attempt)}ms (attempt ${attempt + 2} of ${maxRetries + 1})`,
          );
          return { done: false, pauseMs: retrySleepMs(attempt) };
        }
        if (!isResponse(response)) {
          clearTimeout(timer);
          throw new LenzConnectionError({
            message: `${opts.method} ${opts.path}: fetch returned something that is not a Response.`,
            cause: `The fetch passed to the client resolved to ${shown(response)}.`,
            fix: "Pass a fetch that resolves to a Response (globalThis.fetch does).",
            docUrl: "https://lenz.io/docs/errors",
          });
        }
        if (
          (response.status >= 300 && response.status < 400) ||
          response.type === "opaqueredirect"
        ) {
          // Not a Lenz answer, never followed: no retry, no version check.
          let text = "";
          try {
            text = await response.text();
          } catch {
            // The redirect is known; its body does not matter.
          } finally {
            clearTimeout(timer);
          }
          rethrowIfCallerAbort(signals);
          throw invalidResponse(opts.method, opts.path, response, text, undefined, "redirect");
        }
        const served = response.headers.get("X-Lenz-API-Version")?.trim() ?? "";
        if (served && served !== API_VERSION && response.status < 400) {
          // Another version's success body is not read as this one's: no
          // retry, no typed result. The body goes back as sent. An error
          // answer from another version is still that error (below), typed
          // from its status and code, with the version in `servedVersion`.
          let rawBody = "";
          try {
            rawBody = await response.text();
          } catch {
            // The version is already known; an unreadable body leaves body null.
          } finally {
            clearTimeout(timer);
          }
          // A read the caller aborted is the abort, not a version error.
          rethrowIfCallerAbort(signals);
          let sentBody: Record<string, unknown> | null = null;
          try {
            const parsed: unknown = JSON.parse(rawBody);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              sentBody = parsed as Record<string, unknown>;
            }
          } catch {
            // not JSON: stays null
          }
          const err = new LenzApiVersionError({
            message: `The API answered ${served}; this SDK reads ${API_VERSION} only.`,
            cause: `The response carries X-Lenz-API-Version: ${served}.`,
            fix:
              "If this persists, contact support (https://lenz.io/contact) with the request id; " +
              "lenz-io 2.x reads both versions.",
            docUrl: "https://lenz.io/docs/errors",
            requestId: response.headers.get("X-Request-ID") ?? "",
            statusCode: response.status,
            body: sentBody,
          });
          err.apiVersion = served;
          err.servedVersion = served;
          err.expectedVersion = API_VERSION;
          err.headers = headersOf(response);
          throw err;
        }
        if (response.status < 400) {
          // The attempt's timer stays armed until the body is read: headers
          // arriving is not the response arriving, and a body that stalls
          // after them must not hang the call.
          if (opts.responseType === "bytes") {
            if (response.status !== 200) {
              clearTimeout(timer);
              throw invalidResponse(opts.method, opts.path, response, "", undefined, "empty");
            }
            let buffer: ArrayBuffer;
            try {
              buffer = await response.arrayBuffer();
            } catch (exc) {
              rethrowIfCallerAbort(signals);
              if (controller.signal.aborted) {
                throw new LenzRequestTimeoutError(
                  {
                    message: `${opts.method} ${opts.path} timed out reading the response body`,
                    cause: String(exc),
                    fix: "Retry; if it persists, check the network between you and baseUrl.",
                    docUrl: "https://lenz.io/docs/errors",
                  },
                  { cause: exc },
                );
              }
              throw bodyLost(opts.method, opts.path, response, exc);
            } finally {
              clearTimeout(timer);
            }
            const bytes = new Uint8Array(buffer);
            const fmt =
              typeof opts.query?.format === "string"
                ? opts.query.format.trim().toLowerCase()
                : "docx";
            if (
              fmt === "docx" &&
              (bytes.byteLength < 4 ||
                bytes[0] !== 0x50 ||
                bytes[1] !== 0x4b ||
                bytes[2] !== 0x03 ||
                bytes[3] !== 0x04)
            ) {
              throw invalidResponse(opts.method, opts.path, response, "", undefined, "not_docx");
            }
            return {
              done: true,
              value: {
                data: bytes,
                response,
                headers: response.headers,
              } as unknown as T,
            };
          }

          let text: string;
          try {
            text = await response.text();
          } catch (exc) {
            rethrowIfCallerAbort(signals);
            if (controller.signal.aborted) {
              throw new LenzRequestTimeoutError(
                {
                  message: `${opts.method} ${opts.path} timed out reading the response body`,
                  cause: String(exc),
                  fix: "Retry; if it persists, check the network between you and baseUrl.",
                  docUrl: "https://lenz.io/docs/errors",
                },
                { cause: exc },
              );
            }
            // The answer broke off or did not decode: a transport failure.
            throw bodyLost(opts.method, opts.path, response, exc);
          } finally {
            clearTimeout(timer);
          }
          // Every endpoint this client calls answers with a JSON object: an
          // empty body (a 204 or 205 included) is not a Lenz answer.
          if (text.trim() === "") {
            throw invalidResponse(opts.method, opts.path, response, text, undefined, "empty");
          }
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch (exc) {
            // An HTTP answer that is not JSON: the real status, not a parse
            // error or a transport failure (status 0 means no HTTP answer).
            throw invalidResponse(opts.method, opts.path, response, text, exc);
          }
          // Every Lenz endpoint answers a JSON object. Anything else (an
          // array, a string, `null`) is not a Lenz answer, and reading it
          // as one would fail later with a TypeError far from the cause.
          if (value === null || typeof value !== "object" || Array.isArray(value)) {
            throw invalidResponse(opts.method, opts.path, response, text, undefined, "not_object");
          }
          setRaw(value, text, response);
          return { done: true, value: value as T };
        }
        // Error path. Retry on 5xx + 429; otherwise throw. The attempt's
        // timer stays armed while the error body is read, and is cleared
        // before any retry sleep.
        //
        // A stated wait is honored only up to MAX_RETRY_AFTER_SLEEP. Past that,
        // whether we abort or keep retrying is decided by the typed body `code`
        // — NOT by the status number:
        //
        //  * 429 — throw. The /extract daily cap sends seconds-until-UTC-
        //    midnight, so sleeping it blocks the call for most of a day, and
        //    this sleep sits OUTSIDE the AbortController so `timeoutMs` would
        //    not bound it. The caller gets the true retryAfter and can schedule.
        //  * 503 carrying a Lenz code in UPSTREAM_503_CODES
        //    (`upstream_unavailable` / `capacity`) — throw, same reasoning.
        //    These are the server's own shed/exhaustion responses; they state
        //    an honest 90-120s and burning the 1/2/4s ladder against them is
        //    the opposite of what the header asks (mapResponseToError types
        //    them LenzUpstreamUnavailableError, carrying the true retryAfter).
        //  * every other 5xx, including an UNTYPED 503 — keep retrying on our
        //    own backoff. A proxy / CDN / load-balancer
        //    maintenance-or-overload 503 states a long wait and carries no Lenz
        //    code; the server is down, not pacing us, so an hour-long
        //    Retry-After must become backoff — not an hour-long sleep, and not
        //    an abort of a request our ladder might still satisfy.
        //
        // The cloned-body reads below swallow their own errors, so the
        // caller's signal is checked after each one returns.
        //
        // A request with this key still in flight (the first attempt of this
        // call, or of an earlier one with the caller's key): ask again with the
        // SAME key and body, never a new key, until it answers or the retries
        // or the deadline run out.
        if (response.status === 409 && idempotencyKey && attempt < maxRetries) {
          const code = await bodyErrorCode(response);
          rethrowIfCallerAbort(signals);
          let receipt = false;
          if (code === "idempotency_conflict" && opts.conflictReceipt) {
            receipt = await bodyNames(response, opts.conflictReceipt);
            rethrowIfCallerAbort(signals);
          }
          if (code === "idempotency_conflict" && !receipt) {
            const stated = await statedRetryAfterSeconds(response);
            rethrowIfCallerAbort(signals);
            const waitMs =
              stated !== null && stated <= MAX_RETRY_AFTER_SLEEP
                ? stated * 1000
                : retrySleepMs(attempt);
            if (fits(waitMs)) {
              clearTimeout(timer);
              this.log(
                "debug",
                `[lenz-io] Retrying ${opts.method} ${opts.path} after HTTP 409 (still in flight) in ${waitMs}ms (attempt ${attempt + 2} of ${maxRetries + 1})`,
              );
              return { done: false, pauseMs: waitMs };
            }
          }
        }
        let throwAtOnce = false;
        if (response.status === 429) {
          throwAtOnce = THROW_AT_ONCE_429_CODES.includes(await bodyErrorCode(response));
          rethrowIfCallerAbort(signals);
        } else if (response.status >= 500 && served === API_VERSION) {
          // A 5xx of the current version whose body says sending it again
          // cannot succeed (`retryable: false`, or the code `internal`, work
          // that failed on our side): throw at once. A legacy-version or
          // gateway 5xx (no version header) says nothing of the kind and keeps
          // its ladder.
          throwAtOnce = failureWillNotSucceedAgain(response.status, await bodyJson(response));
          rethrowIfCallerAbort(signals);
        }
        if (
          !throwAtOnce &&
          attempt < maxRetries &&
          (response.status >= 500 || response.status === 429)
        ) {
          const stated = await statedRetryAfterSeconds(response);
          rethrowIfCallerAbort(signals);
          const retryLine = (ms: number) =>
            `[lenz-io] Retrying ${opts.method} ${opts.path} after HTTP ${response.status} in ${ms}ms (attempt ${attempt + 2} of ${maxRetries + 1})`;
          if (stated !== null && stated <= MAX_RETRY_AFTER_SLEEP) {
            if (fits(stated * 1000)) {
              clearTimeout(timer);
              this.log("debug", retryLine(stated * 1000));
              return { done: false, pauseMs: stated * 1000 };
            }
          } else {
            const aborts = stated !== null && (await abortsOnLongStatedWait(response));
            rethrowIfCallerAbort(signals);
            if (!aborts && fits(retrySleepMs(attempt))) {
              clearTimeout(timer);
              this.log("debug", retryLine(retrySleepMs(attempt)));
              return { done: false, pauseMs: retrySleepMs(attempt) };
            }
          }
        }

        let rawBody = "";
        try {
          rawBody = await response.text();
        } catch {
          rethrowIfCallerAbort(signals);
          // A body that stalled until the timer fired, broke off or did not
          // decode: the status stands, the body is lost.
        } finally {
          clearTimeout(timer);
        }
        const err = mapResponseToError(response.status, rawBody, headersOf(response), {
          method: opts.method,
          path: opts.path,
          legacyAliases: this.legacyAliases,
        });
        err.servedVersion = served;
        throw err;
      } finally {
        // Whatever ended the attempt (an abort while an error response was
        // inspected included), its timer and listeners go with it.
        clearTimeout(timer);
        link.unlink();
      }
    };

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      throwIfAborted(signals);
      const outcome = await once(attempt);
      if (outcome.done) return outcome.value;
      await sleep(outcome.pauseMs, signals);
    }

    if (lastErr) {
      throw new LenzConnectionError(
        { message: String(lastErr), cause: String(lastErr) },
        { cause: lastErr },
      );
    }
    throw new LenzAPIError({ message: `${opts.method} ${opts.path} failed without diagnostic` });
  }
}
