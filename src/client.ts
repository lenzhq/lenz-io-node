/**
 * Public Lenz client — canonical `2027-02-01` API surface.
 *
 * Three primary API surfaces (`review`, `extract`, `check`) across six
 * verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) using
 * the unified verdict scale (`Supported | Partly supported | Partly contradicted | Contradicted | Insufficient evidence | Not checked`):
 *
 * - `review` / `reviewFile` — check a whole document, URL, image, or audio
 *   recording in one async call; returns unified `findings[]`, `stats`,
 *   `warnings`, `unchecked[]`, and `suggestion` (`rewrite` and `edits`).
 * - `extract` / `extractFile` — pull checkable factual statements
 *   (`statements[]` with `{ statement, positions }`) out of text, a URL, or an
 *   uploaded file.
 * - `check` — run `fact` or `citation` on 1 to 20 statements and get back
 *   `findings[]`.
 */

import {
  CheckFailedError,
  CheckTimeoutError,
  LenzAPIError,
  LenzAbortError,
  LenzApiVersionError,
  LenzConnectionError,
  LenzError,
  LenzInvalidKeyError,
  LenzInvalidResponseError,
  LenzMissingKeyError,
  LenzRequestTimeoutError,
  LenzValidationError,
  MAX_RETRY_AFTER_SLEEP,
  ReviewFailedError,
  ReviewTimeoutError,
  UPSTREAM_503_CODES,
  failureWillNotSucceedAgain,
  mapResponseToError,
  type UsageErrorCode,
} from "./errors.js";
import type {
  CancelReviewOptions,
  CertificateListPage,
  CheckAndWaitOptions,
  CheckItemInput,
  CheckListPage,
  CheckOptions,
  CheckResult,
  CheckVerifierKind,
  ContinueReviewAndWaitOptions,
  ContinueReviewOptions,
  ExportReviewOptions,
  ExtractFileOptions,
  ExtractInput,
  ExtractResult,
  GetReviewOptions,
  ListCertificatesInput,
  ListChecksInput,
  ListReviewsOptions,
  RequestOptions,
  Result,
  ReviewAndWaitOptions,
  ReviewContinuation,
  ReviewContinueAccepted,
  ReviewContinueResult,
  ReviewExport,
  ReviewFileAndWaitOptions,
  ReviewFileOptions,
  ReviewFull,
  ReviewInput,
  ReviewList,
  ReviewListItem,
  ReviewStarted,
  Usage,
  VerifierKind,
  WaitOptions,
  WarrantyCertificate,
} from "./types.js";
import { hasValidFindings } from "./verdicts.js";
import { VERSION as SDK_VERSION } from "./_version.js";

/** The API version this SDK sends on every request as `X-Lenz-API-Version`. */
export const API_VERSION: string = "2027-02-01";
export const DEFAULT_BASE_URL = "https://lenz.io/api/v1";

const DEFAULT_TIMEOUT_MS = 30_000;
const EXTRACT_TIMEOUT_MS = 150_000;
const AUDIO_EXTRACT_TIMEOUT_MS = 240_000;
const URL_TIMEOUT_FLOOR_MS = 90_000;
const DEFAULT_MAX_RETRIES = 3;
const RETRY_BACKOFF_MS = [1000, 2000, 4000];
const REVIEW_POLL_FLOOR_S = 5;
const REVIEW_DEFAULT_TIMEOUT_MS = 600_000;
const ABORT_CANCEL_BUDGET = 5_000;
const THROW_AT_ONCE_429_CODES: readonly string[] = ["review_in_flight"];
const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_PAGE_SIZE = 100;
const MAX_PDF_PAGE = 300;
const REVIEW_CONTEXT_MAX = 1500;
const MAX_EXCLUDE_SOURCES = 20;
const BODY_TEXT_MAX = 1000;

const RUN_STATUSES: readonly string[] = ["queued", "running", "completed", "failed", "cancelled"];
const JOB_ENDED_STATUSES: readonly string[] = ["completed", "failed", "cancelled"];

const VALID_REVIEW_VERIFIERS: ReadonlySet<string> = new Set([
  "fact",
  "citation",
  "math",
  "visual",
  "logic",
  "reference",
]);
const VALID_CHECK_VERIFIERS: ReadonlySet<string> = new Set(["fact", "citation"]);
const VALID_RUN_STATUSES: ReadonlySet<string> = new Set(RUN_STATUSES);
const VALID_CERTIFICATE_STATUSES: ReadonlySet<string> = new Set([
  "covered",
  "pending_timestamp",
  "withdrawn",
]);
const VALID_TRIAGE_BUCKETS: ReadonlySet<string> = new Set(["fix", "review", "ok", "not_checked"]);

const COPY_OPTION_NAMES: ReadonlySet<string> = new Set([
  "signal",
  "timeoutMs",
  "maxRetries",
  "headers",
  "apiKey",
  "cancelOnAbort",
]);

const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "x-lenz-api-version",
  "idempotency-key",
  "authorization",
  "content-type",
  "content-length",
  "host",
  "transfer-encoding",
]);

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HEADER_VALUE = /^(?:[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?)?$/;

/* eslint-disable no-control-regex -- U+001C-U+001F match Python's str.isspace() (excludes U+FEFF BOM). */
const BLANK = /^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/;
const API_WHITESPACE =
  /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
/* eslint-enable no-control-regex */

const BLANK_SENTENCES = {
  absent: (field: string) => `${field}: Field required`,
  review: "text: send the draft, or one public http(s) URL.",
} as const;

const CITATION_ITEM_ALIASES: Readonly<Record<string, string>> = {
  citedUrl: "cited_url",
  citedDoi: "cited_doi",
  citedTitle: "cited_title",
  citedAuthors: "cited_authors",
  citedYear: "cited_year",
  citedJournal: "cited_journal",
  sourceText: "source_text",
  publishedDate: "published_date",
};
const CHECK_ITEM_WIRE_FIELDS: ReadonlySet<string> = new Set([
  "statement",
  "positions",
  "context",
  "url",
  "doi",
  "cite",
  "cited_url",
  "cited_doi",
  "quotes",
  "cited_title",
  "cited_authors",
  "cited_year",
  "cited_journal",
  "source_text",
  "published_date",
]);
const WEBHOOK_URL_ALIASES: Readonly<Record<string, string>> = {
  webhookUrl: "webhook_url",
};
const REMOVED_REVIEW_OPTIONS: readonly string[] = [
  "escalate",
  "maxCitations",
  "max_citations",
  "maxAssessments",
  "max_assessments",
  "maxVerifications",
  "max_verifications",
  "verdicts",
  "confidence",
  "depth",
  "view",
  "suggestRewrite",
  "suggest_rewrite",
  "allow_without_supplied",
  "allowWithoutSupplied",
];
const REMOVED_GET_REVIEW_OPTIONS: readonly string[] = ["view"];
const REMOVED_CHECK_OPTIONS: readonly string[] = [
  "reviewId",
  "review_id",
  "escalate",
  "maxCitations",
  "max_citations",
  "view",
  "suggestRewrite",
  "suggest_rewrite",
  "allow_without_supplied",
  "allowWithoutSupplied",
  "depth",
];
const REMOVED_CHECK_ITEM_FIELDS: readonly string[] = [
  "review_index",
  "reviewIndex",
  "citation",
  "is_issue",
];
const UPLOAD_FORMATS: ReadonlyArray<{
  ext: string;
  mime: string;
  mediaKind: "document" | "image" | "audio";
}> = [
  {
    ext: ".docx",
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    mediaKind: "document",
  },
  { ext: ".pdf", mime: "application/pdf", mediaKind: "document" },
  { ext: ".png", mime: "image/png", mediaKind: "image" },
  { ext: ".jpg", mime: "image/jpeg", mediaKind: "image" },
  { ext: ".jpeg", mime: "image/jpeg", mediaKind: "image" },
  { ext: ".webp", mime: "image/webp", mediaKind: "image" },
  { ext: ".mp3", mime: "audio/mpeg", mediaKind: "audio" },
  { ext: ".m4a", mime: "audio/mp4", mediaKind: "audio" },
  { ext: ".wav", mime: "audio/wav", mediaKind: "audio" },
  { ext: ".ogg", mime: "audio/ogg", mediaKind: "audio" },
  { ext: ".webm", mime: "audio/webm", mediaKind: "audio" },
];
const SUPPLIED_SOURCE_ALIASES: Readonly<Record<string, string>> = {
  publishedDate: "published_date",
};
const INPUT_SUPPLIED_SOURCES_ALIASES: Readonly<Record<string, string>> = {
  suppliedSources: "supplied_sources",
};
const INPUT_EXCLUDE_SOURCES_ALIASES: Readonly<Record<string, string>> = {
  excludeSources: "exclude_sources",
};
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

const NO_SIGNALS: readonly AbortSignal[] = [];
const NO_HEADERS: HeaderList = [];
const NOT_READ: unique symbol = Symbol("not read");

type HeaderList = ReadonlyArray<readonly [string, string]>;
type CallKind = "request" | "wait" | "submitWait";
type AbortCancelKind = "review" | "check";
type InvalidKind = "not_json" | "not_object" | "empty" | "redirect" | "not_docx";
type RawPath = ReadonlyArray<string | number>;
type IsAbsent = (snake: string, value: unknown) => boolean;

interface CopyOptions {
  signals: readonly AbortSignal[];
  headers: HeaderList;
}

interface Call {
  signals: readonly AbortSignal[];
  headers: HeaderList;
  timeoutMs?: number;
  maxRetries?: number;
  own: RequestOptions;
}

interface ResponseMetaSource {
  status: number;
  headers: Record<string, string>;
  text?: string;
  idempotentReplayed?: boolean;
}

const COPY_OPTIONS = new WeakMap<object, CopyOptions>();
const RAW_SOURCE = new WeakMap<object, { text: string; path: RawPath }>();
const RESPONSE_META = new WeakMap<object, ResponseMetaSource>();
const ARGUMENT_ERRORS = new WeakSet<object>();

/**
 * Where the client may say what it is doing. Every method is optional; the
 * client is silent without one. `console` fits.
 */
export interface LenzLogger {
  /** A retry of a failed attempt, with the reason and the wait. */
  debug?(message: string): void;
  /** Informational lines. */
  info?(message: string): void;
  /** A `cancelOnAbort` cancel that failed or found the run already ended. */
  warn?(message: string): void;
}

export interface LenzOptions {
  /**
   * The API key (or an OAuth access token). Omitted, `LENZ_API_KEY` is read;
   * an explicit empty or whitespace-only string means no key (the environment
   * is not read).
   */
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  /** Inject a custom fetch implementation (testing). Defaults to global fetch. */
  fetch?: typeof fetch;
  /** Receives retry and cancelOnAbort log lines (`console` works). */
  logger?: LenzLogger;
}

/** Options of a `withOptions` copy: the request options, plus `apiKey`. */
export interface ClientCopyOptions extends RequestOptions {
  /**
   * The key (or OAuth access token) the copy sends instead of the client's.
   * Only when absent does the copy keep the client's key; given as `undefined`,
   * `null`, `""`, or whitespace, the copy has no key. Never reads `LENZ_API_KEY`.
   */
  apiKey?: string | null | undefined;
}

interface SendOptions {
  method: "GET" | "POST" | "DELETE";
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
  timeoutMs?: number;
  maxRetries?: number;
  deadlineAt?: number;
  authOptional?: boolean;
  conflictReceipt?: string;
  signals?: readonly AbortSignal[];
  optionHeaders?: HeaderList;
}

// ── Utilities ────────────────────────────────────────────────────────────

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

async function callIdempotencyKey(input: {
  idempotencyKey?: string;
  idempotency?: boolean;
}): Promise<string | undefined> {
  if (input.idempotencyKey !== undefined) return checkedKey(input.idempotencyKey);
  if (input.idempotency === false) return undefined;
  return (await generateUuid()).replace(/-/g, "");
}

async function jobIdempotencyKey(input: {
  idempotencyKey?: string;
  idempotency?: boolean;
}): Promise<string | undefined> {
  if (input.idempotencyKey) return checkedKey(input.idempotencyKey);
  if (input.idempotency === false) return undefined;
  return (await generateUuid()).replace(/-/g, "");
}

async function withIdempotencyKey<T>(key: string | undefined, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (exc) {
    stampIdempotencyKey(exc, key);
    throw exc;
  }
}

function trimAsciiSpace(value: string): string {
  const space = (c: number) => c === 0x20 || (c >= 0x09 && c <= 0x0d);
  let start = 0;
  let end = value.length;
  while (start < end && space(value.charCodeAt(start))) start++;
  while (end > start && space(value.charCodeAt(end - 1))) end--;
  return value.slice(start, end);
}

function usableKey(key: unknown, where: string): string {
  if (typeof key !== "string") return "";
  const trimmed = trimAsciiSpace(key);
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

function envVar(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

function shown(value: unknown): string {
  if (typeof value === "number") return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function argumentError(
  message: string,
  code: UsageErrorCode = "invalid_argument",
  param?: string,
): LenzValidationError {
  const err = new LenzValidationError({ message, code });
  if (param !== undefined) err.param = param;
  ARGUMENT_ERRORS.add(err);
  return err;
}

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

function requireObject(value: unknown, where: string, param: string): void {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw argumentError(
      `${where}: ${param} must be an object.`,
      param === "options" ? "invalid_option" : "invalid_argument",
      param,
    );
  }
}

function checkTimeoutMs(value: unknown, where: string, allowNull = false): void {
  if (value === undefined || (allowNull && value === null)) return;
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

function checkMaxRetries(value: unknown, where: string, allowNull = false): void {
  if (value === undefined || (allowNull && value === null)) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw argumentError(
      `${where}: maxRetries must be a whole number, 0 or more (got ${String(value)}).`,
      "invalid_option",
      "maxRetries",
    );
  }
}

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

function isAbortSignal(value: unknown): value is AbortSignal {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v["aborted"] === "boolean" &&
    typeof v["addEventListener"] === "function" &&
    typeof v["removeEventListener"] === "function"
  );
}

function isHeaderValue(value: string): boolean {
  return HEADER_VALUE.test(value);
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
  if (cancelOnAbort !== undefined && !(kind === "request" && cancelOnAbort === false)) {
    if (kind === "request") {
      throw argumentError(
        `${where}: cancelOnAbort is an option of one wait (reviewAndWait, reviewFileAndWait, ` +
          "continueReviewAndWait, waitForReview, checkAndWait); pass it to the call.",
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
    if (value === null) out.delete(lower);
    else out.set(lower, [name, value]);
  }
  return [...out.values()];
}

function firedSignal(signals: readonly AbortSignal[]): AbortSignal | undefined {
  for (const signal of signals) if (signal.aborted) return signal;
  return undefined;
}

function abortError(signal: AbortSignal): LenzAbortError {
  return new LenzAbortError("The call was aborted by its signal.", { cause: signal.reason });
}

function throwIfAborted(signals: readonly AbortSignal[]): void {
  const fired = firedSignal(signals);
  if (fired) throw abortError(fired);
}

function rethrowIfCallerAbort(signals: readonly AbortSignal[], exc?: unknown): void {
  if (exc instanceof LenzAbortError) throw exc;
  throwIfAborted(signals);
}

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

type AbortContext = Partial<Pick<LenzAbortError, "reviewId" | "runId" | "checkId">>;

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

function snapshotOptions(o: RequestOptions, kind: CallKind): RequestOptions {
  const out: RequestOptions = {};
  if (o.signal !== undefined) out.signal = o.signal;
  if (kind === "request" && o.timeoutMs !== undefined) out.timeoutMs = o.timeoutMs;
  if (kind !== "wait" && o.maxRetries !== undefined) out.maxRetries = o.maxRetries;
  if (o.headers !== undefined) out.headers = { ...o.headers };
  return out;
}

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

function idempotencyKeyIn(headers: Record<string, string> | undefined): string | undefined {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === "idempotency-key" && value) return value;
  }
  return undefined;
}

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
      // Frozen error objects keep what they have.
    }
  }
}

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

function pathId(id: string): string | null {
  if (!id || id === "." || id === "..") return null;
  try {
    return encodeURIComponent(id);
  } catch {
    return null;
  }
}

function camelName(field: string): string {
  return field.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
}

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

function acceptedId(field: string, id: unknown, from: unknown): string {
  if (typeof id === "string" && pathId(id) !== null) return id;
  throw invalidShape(
    from,
    `The API accepted the request with an invalid ${field}.`,
    `The acceptance body carries no usable ${field}.`,
    "Retry the request; contact support with the request id if this persists.",
  );
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function sanitizeContentDispositionFilename(filename: string, fallback: string): string {
  if (hasControlChars(filename)) return fallback;
  const parts = filename.split(/[/\\]/);
  const base = parts[parts.length - 1]?.trim() ?? "";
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
      // Ignore malformed RFC 5987 sequence and fall through.
    }
  }
  if (!parsed) {
    const matchQuoted = header.match(/filename="([^"]+)"/i);
    if (matchQuoted && matchQuoted[1]) parsed = matchQuoted[1];
  }
  if (!parsed) {
    const matchBare = header.match(/filename=([^;\s]+)/i);
    if (matchBare && matchBare[1]) parsed = matchBare[1];
  }
  return parsed ? sanitizeContentDispositionFilename(parsed, fallback) : fallback;
}

function isBinaryFileSource(val: unknown): val is Blob | ArrayBuffer | Uint8Array {
  if (typeof SharedArrayBuffer !== "undefined" && val instanceof SharedArrayBuffer) return false;
  if (typeof Blob !== "undefined" && val instanceof Blob) return true;
  if (typeof ArrayBuffer !== "undefined" && val instanceof ArrayBuffer) return true;
  if (typeof Uint8Array !== "undefined" && val instanceof Uint8Array) return true;
  return false;
}

function resolveUpload(
  file: Blob | ArrayBuffer | Uint8Array,
  filenameOption: string | undefined,
  methodName: string,
): {
  uploadBlob: Blob;
  filename: string;
  isPdf: boolean;
  mediaKind: "document" | "image" | "audio";
} {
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
  const format = UPLOAD_FORMATS.find((entry) => lower.endsWith(entry.ext));
  if (!format) {
    const action = methodName === "extractFile()" ? "extraction" : "review";
    throw argumentError(
      `Unsupported file format for ${action}: ${filename}. Only Word (.docx), PDF (.pdf), image (.png, .jpg, .webp), and audio (.mp3, .m4a, .wav, .ogg, .webm) files are supported.`,
      "invalid_argument",
      "filename",
    );
  }

  const uploadBlob =
    typeof Blob !== "undefined" && file instanceof Blob
      ? file
      : new Blob([file as any], { type: format.mime });
  const mediaKind: "document" | "image" | "audio" = uploadBlob.type.startsWith("audio/")
    ? "audio"
    : uploadBlob.type.startsWith("image/")
      ? "image"
      : format.mediaKind;

  return { uploadBlob, filename, isPdf: format.ext === ".pdf", mediaKind };
}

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

// ── Shape validators & response metadata ─────────────────────────────────

function rejectRemovedOptions(
  obj: Record<string, unknown>,
  removedKeys: readonly string[],
  where: string,
  paramPrefix = "",
): void {
  for (const key of removedKeys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      throw argumentError(
        `${where}: '${key}' was removed in v5.0.0.`,
        "invalid_option",
        paramPrefix ? `${paramPrefix}.${key}` : key,
      );
    }
  }
}

function checkRunStatus(status: unknown, where: string): void {
  if (status !== undefined && (typeof status !== "string" || !VALID_RUN_STATUSES.has(status))) {
    throw argumentError(
      `${where}: status must be "queued", "running", "completed", "failed", or "cancelled" (got ${shown(status)}).`,
      "invalid_argument",
      "status",
    );
  }
}

function conflictReceiptId(exc: unknown, field: string): string | null {
  if (
    !(exc instanceof LenzError) ||
    exc.statusCode !== 409 ||
    exc.code !== "idempotency_conflict" ||
    (exc.servedVersion && exc.servedVersion !== API_VERSION)
  ) {
    return null;
  }
  const value = exc.body?.[field];
  return typeof value === "string" && value !== "" ? value : null;
}

function assertValidFindings(method: string, path: string, body: unknown): void {
  if (
    isPlainObject(body) &&
    body["findings"] !== undefined &&
    !hasValidFindings(body["findings"])
  ) {
    throw unexpectedAnswer(method, path, body);
  }
}

function isCheckBody(body: unknown, checkId: string): body is CheckResult {
  if (!isPlainObject(body)) return false;
  return (
    body["check_id"] === checkId &&
    typeof body["status"] === "string" &&
    VALID_RUN_STATUSES.has(body["status"]) &&
    (body["status"] === "queued"
      ? body["findings"] === undefined || hasValidFindings(body["findings"])
      : hasValidFindings(body["findings"]))
  );
}

function isReviewBody(body: unknown, reviewId: string): body is ReviewFull {
  if (!isPlainObject(body)) return false;
  return (
    body["review_id"] === reviewId &&
    typeof body["status"] === "string" &&
    VALID_RUN_STATUSES.has(body["status"]) &&
    hasValidFindings(body["findings"])
  );
}

function isContinuationBlock(v: unknown, expectedRunId?: string): v is ReviewContinuation {
  if (!isPlainObject(v)) return false;
  const runId = v["run_id"];
  const status = v["status"];
  if (typeof runId !== "string" || runId === "") return false;
  if (expectedRunId !== undefined && runId !== expectedRunId) return false;
  if (typeof status !== "string" || !VALID_RUN_STATUSES.has(status)) return false;
  if (!isPlainObject(v["progress"]) || !isPlainObject(v["credits"])) return false;
  return true;
}

function isContinueAcceptedBody(body: unknown, reviewId: string): body is ReviewContinueAccepted {
  if (!isPlainObject(body)) return false;
  return body["review_id"] === reviewId && isContinuationBlock(body["continuation"]);
}

function unexpectedAnswer(method: string, path: string, body: unknown): LenzInvalidResponseError {
  return invalidShape(
    body,
    `${method} ${path} returned an unexpected response body.`,
    "The answer is not the shape the API documents for this call.",
    "Retry; if it persists, contact support (https://lenz.io/contact) with the request id.",
  );
}

function asResult<T>(value: T): Result<T> {
  return value as Result<T>;
}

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

function clippedBodyText(text: string): string {
  if (text.length <= BODY_TEXT_MAX) return text;
  const last = text.charCodeAt(BODY_TEXT_MAX - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? BODY_TEXT_MAX - 1 : BODY_TEXT_MAX;
  return `${text.slice(0, end)}…`;
}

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
  }
  return out === undefined ? s : out + s.slice(out.length);
}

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

function headersOf(response: Response): Record<string, string> {
  const out: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    out[name] = value;
  });
  return out;
}

function partAt(body: unknown, path: RawPath): unknown {
  let node: unknown = body;
  for (const step of path) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[step];
  }
  return node;
}

function defineRaw(target: object, text: string, path: RawPath): void {
  if (Object.prototype.hasOwnProperty.call(target, "raw") || !Object.isExtensible(target)) return;
  RAW_SOURCE.set(target, { text, path });
  Object.defineProperty(target, "raw", {
    get: () => partAt(JSON.parse(text), path),
    enumerable: false,
    configurable: true,
  });
}

function attachRaw(node: unknown, text: string, path: RawPath): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => attachRaw(item, text, [...path, i]));
    return;
  }
  if (!isPlainObject(node)) return;
  defineRaw(node, text, path);
  for (const [key, value] of Object.entries(node)) {
    if (value !== null && typeof value === "object") {
      attachRaw(value, text, [...path, key]);
    }
  }
}

function isIdempotentReplayed(headers: Record<string, string>): boolean {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "idempotent-replayed") {
      return value.trim().toLowerCase() === "true";
    }
  }
  return false;
}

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

function setRaw(value: object, text: string, response: Response): void {
  attachRaw(value, text, []);
  defineMeta(value, { status: response.status, headers: headersOf(response), text });
}

function wasIdempotentReplayed(from: object): boolean {
  const meta = RESPONSE_META.get(from);
  if (meta !== undefined) {
    return meta.idempotentReplayed ?? isIdempotentReplayed(meta.headers);
  }
  return (from as { idempotentReplayed?: unknown }).idempotentReplayed === true;
}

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

function conflictReceipt<T extends object>(receipt: T, exc: LenzError): T {
  if (exc.body) defineRaw(receipt, JSON.stringify(exc.body), []);
  defineMeta(receipt, { status: exc.statusCode, headers: { ...(exc.headers ?? {}) } });
  return settled(receipt, true);
}

function isResponse(value: unknown): value is Response {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Response).status === "number" &&
    typeof (value as Response).text === "function" &&
    typeof (value as Response).headers?.get === "function"
  );
}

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
  return err;
}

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

function isPollableError(exc: unknown): boolean {
  if (exc instanceof LenzError) return !ARGUMENT_ERRORS.has(exc);
  return true;
}

function isRateLimit(exc: unknown): boolean {
  return exc instanceof LenzError && exc.statusCode === 429;
}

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

async function statedRetryAfterSeconds(response: Response): Promise<number | null> {
  let raw: unknown = response.headers.get("Retry-After");
  if (raw === null || String(raw).trim() === "") {
    try {
      const body: unknown = await response.clone().json();
      const bag = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
      const candidate = bag ? bag["retry_after"] : null;
      raw =
        candidate !== null && candidate !== undefined && String(candidate).trim() !== ""
          ? candidate
          : null;
    } catch {
      return null;
    }
  }
  if (raw === null || raw === undefined || String(raw).trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : null;
}

function hasText(value: unknown): value is string {
  return typeof value === "string" && !BLANK.test(value);
}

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

function stripApiWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isApiWhitespaceCode(value.charCodeAt(start))) start++;
  while (end > start && isApiWhitespaceCode(value.charCodeAt(end - 1))) end--;
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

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

// ── Input alias & validation helpers ─────────────────────────────────────

const undefinedIsAbsent: IsAbsent = (_snake, value) => value === undefined;
const nullOrUndefinedIsAbsent: IsAbsent = (_snake, value) => value === undefined || value === null;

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
    if (value === undefined && (camel || snakes.has(k))) continue;
    const name = camel ? aliases[k]! : k;
    if (Object.hasOwn(out, name)) continue;
    out[name] = value;
  }
  return out;
}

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

function resolveMaxChecks(input: Record<string, unknown>, where: string): number | undefined {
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
  const maxChecks = resolveMaxChecks(rec, where);
  const body: Record<string, unknown> = {};
  if (itemIds !== undefined) body.item_ids = itemIds;
  if (verifiers !== undefined) body.verifiers = verifiers;
  if (maxChecks !== undefined) body.max_checks = maxChecks;
  return body;
}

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

function checkBody(input: CheckOptions): Record<string, unknown> {
  const rawInput = input as unknown as Record<string, unknown>;
  rejectRemovedOptions(rawInput, REMOVED_CHECK_OPTIONS, "check()");
  const verifier: CheckVerifierKind = (input.verifier ?? "fact") as CheckVerifierKind;
  if (typeof verifier !== "string" || !VALID_CHECK_VERIFIERS.has(verifier)) {
    throw argumentError(
      `check(): verifier must be "fact" or "citation" (got ${shown(verifier)}).`,
      "invalid_option",
      "verifier",
    );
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
    rejectRemovedOptions(fields, REMOVED_CHECK_ITEM_FIELDS, `check() items[${i}]`, `items[${i}]`);
    checkAliases(
      fields,
      CITATION_ITEM_ALIASES,
      `check() items[${i}]`,
      undefinedIsAbsent,
      `items[${i}]`,
    );
    if (!hasText(fields["statement"])) {
      throw blankInput(
        `items[${i}] is blank.`,
        "blank_input",
        "Each item must have a non-empty `statement`.",
        `items[${i}]`,
      );
    }
    const mapped = toWireNames(fields, CITATION_ITEM_ALIASES);
    const wire: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(mapped)) {
      if (!CHECK_ITEM_WIRE_FIELDS.has(key) || val === undefined) continue;
      if ((key === "quotes" || key === "cited_authors") && val === null) continue;
      if (key === "cited_year" && typeof val === "number") {
        wire[key] = String(val);
        continue;
      }
      wire[key] = val;
    }
    return wire;
  });

  const body: Record<string, unknown> = { verifier, items };

  checkAliases(
    rawInput,
    { suggestEdits: "suggest_edits" },
    "check()",
    nullOrUndefinedIsAbsent,
    "suggestEdits",
  );
  const rawSuggestEdits =
    input.suggestEdits !== undefined && input.suggestEdits !== null
      ? input.suggestEdits
      : input.suggest_edits;
  const suggestEdits = rawSuggestEdits === null ? undefined : rawSuggestEdits;
  if (suggestEdits !== undefined && typeof suggestEdits !== "boolean") {
    throw argumentError(
      `check(): suggestEdits must be a boolean (got ${shown(suggestEdits)}).`,
      "invalid_argument",
      "suggestEdits",
    );
  }
  if (suggestEdits !== undefined) body.suggest_edits = suggestEdits;
  if (input.context !== undefined) body.context = input.context;
  if (input.language) body.language = input.language;
  if (input.visibility) body.visibility = input.visibility;
  checkAliases(rawInput, WEBHOOK_URL_ALIASES, "check()", nullOrUndefinedIsAbsent, "webhookUrl");
  const webhookUrl =
    input.webhookUrl !== undefined && input.webhookUrl !== null
      ? input.webhookUrl
      : input.webhook_url;
  if (webhookUrl !== undefined && webhookUrl !== null) body.webhook_url = webhookUrl;
  if (input.wait !== undefined) body.wait = input.wait;
  const suppliedSources = resolveSuppliedSources(rawInput, "check()");
  if (suppliedSources !== undefined) body.supplied_sources = suppliedSources;
  const excludeSources = resolveExcludeSources(rawInput, "check()");
  if (excludeSources !== undefined) body.exclude_sources = excludeSources;
  return body;
}

async function bodyJson(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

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

class CancelBudgetSpent extends Error {}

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

// ── Client ───────────────────────────────────────────────────────────────

export class Lenz {
  private apiKey: string;
  private baseUrl: string;
  private timeoutMs: number;
  private maxRetries: number;
  private fetchImpl: typeof fetch;
  private logger: LenzLogger | undefined;
  private copyTimeoutMs: number | undefined;

  constructor(opts: LenzOptions = {}) {
    requireObject(opts, "new Lenz()", "options");
    checkTimeoutMs(opts.timeoutMs, "new Lenz()", true);
    checkMaxRetries(opts.maxRetries, "new Lenz()", true);
    const key = opts.apiKey ?? envVar("LENZ_API_KEY");
    this.apiKey = usableKey(key, "new Lenz()");
    this.copyTimeoutMs = undefined;
    this.baseUrl = (opts.baseUrl ?? envVar("LENZ_BASE_URL") ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.logger = opts.logger;
  }

  /**
   * A lightweight copy of this client with overridden request options or
   * `apiKey`, sharing the underlying transport (`fetch`, `baseUrl`, `logger`).
   */
  withOptions(opts: ClientCopyOptions): this {
    const o = checkOptions(opts, "withOptions()", "request");
    const given = (opts ?? {}) as Record<string, unknown>;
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
      copy.copyTimeoutMs = o.timeoutMs;
    }
    if (o.maxRetries !== undefined) copy.maxRetries = o.maxRetries;
    COPY_OPTIONS.set(copy, {
      signals: o.signal
        ? [...(base?.signals ?? NO_SIGNALS), o.signal]
        : (base?.signals ?? NO_SIGNALS),
      headers: mergeHeaders(base?.headers ?? NO_HEADERS, o.headers),
    });
    return copy;
  }

  // ── Extract (`POST /extract`, `POST /extract/file`) ──

  /** Pull checkable factual statements (`statements[]`) out of text or a public URL. */
  async extract(input: ExtractInput, options?: RequestOptions): Promise<Result<ExtractResult>> {
    requireObject(input, "extract()", "input");
    const call = resolveCall(this, options, "extract()");
    const body: Record<string, unknown> = { text: input.text };
    const context = resolveReviewContext(input, "extract()");
    if (context !== undefined) body.context = context;
    if (input.language) body.language = input.language;
    if (input.focus) body.focus = input.focus;
    if (input.locate !== undefined) body.locate = input.locate;
    const idempotencyKey = await callIdempotencyKey(input);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const out = await this.request<ExtractResult>({
      method: "POST",
      path: "/extract",
      json: body,
      headers,
      ...transportOf(call),
      timeoutMs:
        call.timeoutMs ?? this.copyTimeoutMs ?? Math.max(this.timeoutMs, EXTRACT_TIMEOUT_MS),
    });
    return asResult(out);
  }

  /** Pull checkable factual statements (`statements[]`) out of an uploaded document, image, or audio file. */
  async extractFile(
    file: Blob | ArrayBuffer | Uint8Array,
    options: ExtractFileOptions = {},
  ): Promise<Result<ExtractResult>> {
    requireObject(options, "extractFile()", "options");
    const call = resolveCall(this, options, "extractFile()");
    const { uploadBlob, filename, isPdf, mediaKind } = resolveUpload(
      file,
      options.filename,
      "extractFile()",
    );
    checkPdfPageRange(options.startPage, options.endPage, isPdf, "extractFile()");

    const form = new FormData();
    form.append("file", uploadBlob, filename);
    if (options.language) form.append("language", options.language);
    if (options.focus) form.append("focus", options.focus);
    if (typeof options.locate === "boolean")
      form.append("locate", options.locate ? "true" : "false");
    if (options.startPage !== undefined) form.append("start_page", String(options.startPage));
    if (options.endPage !== undefined) form.append("end_page", String(options.endPage));

    const idempotencyKey = await callIdempotencyKey(options);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const extractFloorMs = mediaKind === "audio" ? AUDIO_EXTRACT_TIMEOUT_MS : EXTRACT_TIMEOUT_MS;

    const out = await this.request<ExtractResult>({
      method: "POST",
      path: "/extract/file",
      body: form,
      headers,
      ...transportOf(call),
      timeoutMs: call.timeoutMs ?? this.copyTimeoutMs ?? Math.max(this.timeoutMs, extractFloorMs),
    });
    return asResult(out);
  }

  // ── Usage (`GET /me/usage`) ──

  /** Read the account's check balance (`credits`), per-action prices (`costs`), and `/extract` counter. */
  async usage(options?: RequestOptions): Promise<Result<Usage>> {
    const call = resolveCall(this, options, "usage()");
    const usage = await this.request<Usage>({
      method: "GET",
      path: "/me/usage",
      ...transportOf(call),
    });
    return asResult(usage);
  }

  // ── Review (`POST /review`, `POST /review/file`, `GET /reviews*`, `/continue`, `/cancel`, `/export`) ──

  /** Start a document review across applicable verifiers (`POST /api/v1/review`). */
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
    const rawInput = input as unknown as Record<string, unknown>;
    rejectRemovedOptions(rawInput, REMOVED_REVIEW_OPTIONS, where);
    const body: Record<string, unknown> = { text: input.text };
    const context = resolveReviewContext(input, where);
    if (context !== undefined) body.context = context;
    if (input.language) body.language = input.language;
    checkAliases(rawInput, WEBHOOK_URL_ALIASES, where, nullOrUndefinedIsAbsent, "webhookUrl");
    if (input.webhookUrl !== undefined && input.webhookUrl !== null) {
      body.webhook_url = input.webhookUrl;
    }
    body.visibility = input.visibility ?? "private";
    const maxChecks = resolveMaxChecks(rawInput, where);
    if (maxChecks !== undefined) body.max_checks = maxChecks;
    const verifiers = resolveVerifiers(rawInput, where);
    if (verifiers !== undefined) body.verifiers = verifiers;
    if (input.suggestEdits) body.suggest_edits = true;
    const suppliedSources = resolveSuppliedSources(rawInput, where);
    if (suppliedSources !== undefined) body.supplied_sources = suppliedSources;
    const excludeSources = resolveExcludeSources(rawInput, where);
    if (excludeSources !== undefined) body.exclude_sources = excludeSources;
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
      const reviewId = conflictReceiptId(exc, "review_id");
      if (reviewId !== null) {
        return conflictReceipt({ review_id: reviewId, status: "queued" }, exc as LenzError);
      }
      throw exc;
    }
  }

  /**
   * Read a review (`GET /api/v1/reviews/{review_id}`).
   * Filter `findings[]` with `{ triage: ["fix", "review"] }`, or select a
   * continuation run with `{ runId }`.
   */
  async getReview(
    reviewId: string,
    opts: GetReviewOptions & RequestOptions = {},
  ): Promise<Result<ReviewFull>> {
    requirePathId("getReview", "review_id", reviewId);
    requireObject(opts, "getReview()", "options");
    rejectRemovedOptions(
      opts as unknown as Record<string, unknown>,
      REMOVED_GET_REVIEW_OPTIONS,
      "getReview()",
    );
    const call = resolveCall(this, opts, "getReview()");
    return asResult(
      await this._getReview(reviewId, opts, {
        ...transportOf(call),
        authRequired: false,
        authOptional: true,
      }),
    );
  }

  private async _getReview(
    reviewId: string,
    opts: GetReviewOptions,
    transport: Partial<SendOptions> = {},
  ): Promise<ReviewFull> {
    const id = requirePathId("getReview", "review_id", reviewId);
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
        if (typeof item !== "string" || !VALID_TRIAGE_BUCKETS.has(item)) {
          throw argumentError(
            `getReview(): triage values must be "fix", "review", "ok", or "not_checked" (got ${JSON.stringify(item)}).`,
            "invalid_argument",
            "triage",
          );
        }
        triageList.push(item);
      }
      if (triageList.length === 0) triageList = undefined;
    }
    const runId = resolveRunId(opts as unknown as Record<string, unknown>, "getReview()");
    const query: SendOptions["query"] = {};
    if (triageList) query["triage"] = triageList;
    if (runId !== undefined) query["run_id"] = runId;
    const body = await this.request<ReviewFull>({
      method: "GET",
      path: `/reviews/${id}`,
      query: Object.keys(query).length > 0 ? query : undefined,
      ...transport,
    });
    assertValidFindings("GET", `/reviews/${id}`, body);
    return body;
  }

  /**
   * Check what a finished review left open (`POST /api/v1/reviews/{review_id}/continue`).
   * Resolves to `ReviewFull` (HTTP 200) if nothing eligible remains, or
   * `ReviewContinueAccepted` (HTTP 202) when a continuation starts.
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
      if (isReviewBody(raw, reviewId)) {
        return settled(raw, false);
      }
      if (isContinueAcceptedBody(raw, reviewId)) {
        return settled(raw, false);
      }
      throw unexpectedAnswer("POST", `/reviews/${id}/continue`, raw);
    } catch (exc) {
      const namedRunId = conflictReceiptId(exc, "run_id");
      if (namedRunId !== null) {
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
          exc as LenzError,
        );
      }
      throw exc;
    }
  }

  /** Continue a review and poll until the continuation reaches a terminal status. */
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
                // Swallow callback errors.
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
          () => (ended.value ? null : reviewId),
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
                failed: (review) => new ReviewFailedError(review),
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

  /** Stop a review (or a specific continuation run via `runId`). */
  async cancelReview(reviewId: string, options?: CancelReviewOptions): Promise<Result<ReviewFull>> {
    requirePathId("cancelReview", "review_id", reviewId);
    const runId =
      options && typeof options === "object" && !Array.isArray(options)
        ? resolveRunId(options as unknown as Record<string, unknown>, "cancelReview()")
        : undefined;
    const call = resolveCall(this, options, "cancelReview()");
    return asResult(await this._cancelReview(reviewId, transportOf(call), runId));
  }

  private async _cancelReview(
    reviewId: string,
    transport: Partial<SendOptions>,
    runId?: string,
  ): Promise<ReviewFull> {
    const id = requirePathId("cancelReview", "review_id", reviewId);
    const body = await this.request<unknown>({
      method: "POST",
      path: `/reviews/${id}/cancel`,
      query: runId !== undefined ? { run_id: runId } : undefined,
      ...transport,
    });
    if (!isReviewBody(body, reviewId)) {
      throw unexpectedAnswer("POST", `/reviews/${id}/cancel`, body);
    }
    return body;
  }

  /** Delete an owned review (`DELETE /api/v1/reviews/{review_id}`). Idempotent (`true` on 200 or 404). */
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

  /** List reviews of the account (`GET /api/v1/reviews`), newest first, paginated. */
  async listReviews(options: ListReviewsOptions = {}): Promise<Result<ReviewList>> {
    requireObject(options, "listReviews", "options");
    const { page = 1, pageSize, status, createdAfter, ...opts } = options;
    checkPageSize(pageSize, "listReviews");
    checkRunStatus(status, "listReviews()");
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
    return asResult(body);
  }

  /** Iterate through every review of the account across pages, newest first. */
  listAllReviews(options: ListReviewsOptions = {}): AsyncIterable<ReviewListItem> {
    requireObject(options, "listAllReviews", "options");
    const { page, pageSize, status, createdAfter, ...opts } = options;
    const first = startPage(page, "listAllReviews()");
    checkPageSize(pageSize, "listAllReviews");
    checkRunStatus(status, "listAllReviews()");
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

  /** Start a review and poll until completion (`ReviewFull`), throwing `ReviewFailedError` or `ReviewTimeoutError`. */
  async reviewAndWait(
    input: ReviewInput,
    opts: ReviewAndWaitOptions = {},
  ): Promise<Result<ReviewFull>> {
    requireObject(input, "reviewAndWait()", "input");
    requireObject(opts, "reviewAndWait()", "options");
    checkWaitBudget(opts.timeoutMs, "reviewAndWait()");
    reviewText(input);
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
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        return this._cancellingOnAbort(
          cancelOnAbort,
          call,
          "review",
          () => (ended.value ? null : reviewId),
          () =>
            withAbortContext({ reviewId }, () =>
              this._waitJob<ReviewFull>({
                deadline,
                path: `/reviews/${encodeURIComponent(reviewId)}`,
                id: ["review_id", reviewId],
                call,
                read: (transport) => this._getReview(reviewId, {}, transport),
                isBody: (body): body is ReviewFull => isReviewBody(body, reviewId),
                failed: (review) => new ReviewFailedError(review),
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

  /** Upload a `.docx`, `.pdf`, image, or audio file for review (`POST /api/v1/review/file`). */
  async reviewFile(
    file: Blob | ArrayBuffer | Uint8Array,
    options: ReviewFileOptions = {},
  ): Promise<Result<ReviewStarted>> {
    requireObject(options, "reviewFile()", "options");
    const rawOpts = options as unknown as Record<string, unknown>;
    rejectRemovedOptions(rawOpts, REMOVED_REVIEW_OPTIONS, "reviewFile()");
    checkAliases(
      rawOpts,
      WEBHOOK_URL_ALIASES,
      "reviewFile()",
      nullOrUndefinedIsAbsent,
      "webhookUrl",
    );
    const { uploadBlob, filename, isPdf, mediaKind } = resolveUpload(
      file,
      options.filename,
      "reviewFile()",
    );
    checkPdfPageRange(options.startPage, options.endPage, isPdf, "reviewFile()");

    const form = new FormData();
    form.append("file", uploadBlob, filename);
    if (options.language) form.append("language", options.language);
    if (options.visibility) form.append("visibility", options.visibility);
    if (options.webhookUrl !== undefined && options.webhookUrl !== null) {
      form.append("webhook_url", options.webhookUrl);
    }
    if (options.startPage !== undefined) form.append("start_page", String(options.startPage));
    if (options.endPage !== undefined) form.append("end_page", String(options.endPage));
    const maxChecks = resolveMaxChecks(rawOpts, "reviewFile()");
    if (maxChecks !== undefined) form.append("max_checks", String(maxChecks));
    const verifiers = resolveVerifiers(rawOpts, "reviewFile()");
    if (verifiers !== undefined) form.append("verifiers", JSON.stringify(verifiers));
    if (options.suggestEdits !== undefined) {
      form.append("suggest_edits", options.suggestEdits ? "true" : "false");
    }
    const suppliedSources = resolveSuppliedSources(rawOpts, "reviewFile()");
    if (suppliedSources !== undefined) {
      form.append("supplied_sources", JSON.stringify(suppliedSources));
    }
    const excludeSources = resolveExcludeSources(rawOpts, "reviewFile()");
    if (excludeSources !== undefined) {
      form.append("exclude_sources", JSON.stringify(excludeSources));
    }

    const call = resolveCall(this, options, "reviewFile()");
    const idempotencyKey = await jobIdempotencyKey(options);
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const timeoutFloor =
      mediaKind === "audio"
        ? EXTRACT_TIMEOUT_MS
        : mediaKind === "image"
          ? URL_TIMEOUT_FLOOR_MS
          : undefined;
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
      const reviewId = conflictReceiptId(exc, "review_id");
      if (reviewId !== null) {
        return asResult(
          conflictReceipt({ review_id: reviewId, status: "queued" }, exc as LenzError),
        );
      }
      throw exc;
    }
  }

  /** Upload a file for review and wait until completion. */
  async reviewFileAndWait(
    file: Blob | ArrayBuffer | Uint8Array,
    options: ReviewFileAndWaitOptions = {},
  ): Promise<Result<ReviewFull>> {
    requireObject(options, "reviewFileAndWait()", "options");
    rejectRemovedOptions(
      options as unknown as Record<string, unknown>,
      REMOVED_REVIEW_OPTIONS,
      "reviewFileAndWait()",
    );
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
          maxChecks: options.maxChecks,
          max_checks: options.max_checks,
          verifiers: options.verifiers,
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
            () => (ended.value ? null : reviewId),
            () =>
              withAbortContext({ reviewId }, () =>
                this._waitJob<ReviewFull>({
                  deadline,
                  path: `/reviews/${encodeURIComponent(reviewId)}`,
                  id: ["review_id", reviewId],
                  call,
                  read: (transport) => this._getReview(reviewId, {}, transport),
                  isBody: (body): body is ReviewFull => isReviewBody(body, reviewId),
                  failed: (review) => new ReviewFailedError(review),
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
              // Best-effort cancel on timeout.
            }
          }
          throw exc;
        }
      }),
    );
  }

  /** Poll an existing review until it reaches a terminal state. */
  async waitForReview(
    reviewId: string,
    options: WaitOptions & { onUpdate?: (review: ReviewFull) => void } = {},
  ): Promise<Result<ReviewFull>> {
    const encodedId = requirePathId("waitForReview", "review_id", reviewId);
    const rawId = reviewId.trim();
    requireObject(options, "waitForReview()", "options");
    checkWaitBudget(options.timeoutMs, "waitForReview()");
    const timeoutMs = options.timeoutMs ?? REVIEW_DEFAULT_TIMEOUT_MS;
    const onUpdate = options.onUpdate;
    const call = resolveCall(this, options, "waitForReview()", "wait");
    const cancelOnAbort = options.cancelOnAbort === true;
    const deadline = Date.now() + timeoutMs;
    const ended = { value: false };

    return asResult(
      await this._cancellingOnAbort(
        cancelOnAbort,
        call,
        "review",
        () => (ended.value ? null : rawId),
        () =>
          withAbortContext({ reviewId: rawId }, () =>
            this._waitJob<ReviewFull>({
              deadline,
              path: `/reviews/${encodedId}`,
              id: ["review_id", rawId],
              call,
              read: (transport) => this._getReview(rawId, {}, transport),
              isBody: (body): body is ReviewFull => isReviewBody(body, rawId),
              failed: (review) => new ReviewFailedError(review),
              timedOut: (last) => new ReviewTimeoutError(rawId, last, timeoutMs),
              onUpdate,
              ended,
            }),
          ),
        rawId,
      ),
    );
  }

  /** Export the annotated `.docx` or sign-off `.pdf` document for a completed review. */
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

  // ── Verifier check (`POST /check`, `GET /checks*`, `POST /checks/{id}/cancel`, `DELETE /checks/{id}`) ──

  /** Run `"fact"` (default) or `"citation"` on 1 to 20 statements (`POST /api/v1/check`). */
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
      assertValidFindings("POST", "/check", raw);
      return settled(raw, false);
    } catch (exc) {
      const named = conflictReceiptId(exc, "check_id");
      if (named !== null) {
        return conflictReceipt<CheckResult>(
          {
            check_id: named,
            verifier: (body["verifier"] as CheckVerifierKind) ?? "fact",
            status: "queued",
            result: null,
            created_at: "",
            completed_at: null,
            language: (body["language"] as string) ?? "en",
            poll_after_seconds: null,
            stats: {
              triage: { fix: 0, review: 0, ok: 0, not_checked: 0 },
              completed: 0,
              failed: 0,
              unchecked: 0,
              sources: 0,
              domains: null,
            },
            credits: { charged: 0 },
            findings: [],
            failure: null,
          },
          exc as LenzError,
        );
      }
      throw exc;
    }
  }

  /** Read a `/check` run by id (`GET /api/v1/checks/{check_id}`). */
  async getCheck(checkId: string, options?: RequestOptions): Promise<Result<CheckResult>> {
    requirePathId("getCheck", "check_id", checkId);
    const call = resolveCall(this, options, "getCheck()");
    return asResult(await this._getCheck(checkId, transportOf(call)));
  }

  private async _getCheck(
    checkId: string,
    transport: Partial<SendOptions> = {},
  ): Promise<CheckResult> {
    const id = requirePathId("getCheck", "check_id", checkId);
    const body = await this.request<CheckResult>({
      method: "GET",
      path: `/checks/${id}`,
      ...transport,
    });
    assertValidFindings("GET", `/checks/${id}`, body);
    return body;
  }

  /** Cancel an in-flight `/check` run (`POST /api/v1/checks/{check_id}/cancel`). */
  async cancelCheck(checkId: string, options?: RequestOptions): Promise<Result<CheckResult>> {
    requirePathId("cancelCheck", "check_id", checkId);
    const call = resolveCall(this, options, "cancelCheck()");
    return asResult(await this._cancelCheck(checkId, transportOf(call)));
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
    return body;
  }

  /** List the account's checks (`GET /api/v1/checks`), newest first, paginated. */
  async listChecks(
    input: ListChecksInput = {},
    options?: RequestOptions,
  ): Promise<Result<CheckListPage>> {
    requireObject(input, "listChecks()", "input");
    if (options !== undefined) requireObject(options, "listChecks()", "options");
    const { page: rawPage, pageSize, verifier, status, createdAfter, ...reqInput } = input;
    const page = checkOptionalPage(rawPage, "listChecks()");
    checkPageSize(pageSize, "listChecks");
    if (
      verifier !== undefined &&
      (typeof verifier !== "string" || !VALID_CHECK_VERIFIERS.has(verifier))
    ) {
      throw argumentError(
        `listChecks(): verifier must be "fact" or "citation" (got ${shown(verifier)}).`,
        "invalid_argument",
        "verifier",
      );
    }
    checkRunStatus(status, "listChecks()");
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
        status,
        created_after: trimmedCreatedAfter,
      },
      ...transportOf(call),
    });
    return asResult(body);
  }

  /** Delete an owned check (`DELETE /api/v1/checks/{check_id}`). Idempotent (`true` on 200 or 404). */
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

  /** Run a `/check` and wait until completion (`CheckResult`). */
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
                // Swallow callback errors.
              }
            }
            throwIfAborted(call.signals);
            if (started.status === "completed") return started;
            throw new CheckFailedError(started);
          });
        }
        const deadline = Date.now() + timeoutMs;
        const ended = { value: false };
        return this._cancellingOnAbort(
          cancelOnAbort,
          call,
          "check",
          () => (ended.value ? null : checkId),
          () =>
            withAbortContext({ checkId }, () =>
              this._waitJob<CheckResult>({
                deadline,
                path: `/checks/${encodeURIComponent(checkId)}`,
                id: ["check_id", checkId],
                call,
                read: (transport) => this._getCheck(checkId, transport),
                isBody: (res): res is CheckResult => isCheckBody(res, checkId),
                failed: (check) => new CheckFailedError(check),
                timedOut: (last) => new CheckTimeoutError(checkId, last, timeoutMs),
                onUpdate,
                ended,
                idempotentReplayed: replayed,
              }),
            ),
        );
      }),
    );
  }

  // ── Warranty certificates (`GET /certificates`, `GET /certificates/{certificate_id}`) ──

  /** List Covered Verification warranty certificates held by the account (`GET /api/v1/certificates`). */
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

  /** Download the signed JSON Covered Verification warranty certificate (`GET /api/v1/certificates/{certificate_id}`). */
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

  // ── Internal poll & abort helpers ──

  private async _waitJob<T extends { status: string; poll_after_seconds: number | null }>(job: {
    deadline: number;
    path: string;
    id: readonly [field: string, value: string];
    call?: Call;
    read: (transport: Partial<SendOptions>) => Promise<unknown>;
    isBody: (body: unknown) => body is T;
    statusOf?: (current: T) => string;
    rawStatusOf?: (body: unknown) => unknown;
    returnOnFailedOrCancelled?: boolean;
    failed: (current: T) => Error;
    timedOut: (last: T | null) => Error;
    onUpdate?: (current: T) => void;
    ended?: { value: boolean };
    idempotentReplayed?: boolean;
  }): Promise<T> {
    const { deadline } = job;
    const signals = job.call?.signals ?? NO_SIGNALS;
    const optionHeaders = job.call?.headers ?? NO_HEADERS;
    let last: T | null = null;
    let lastJson = "";
    let unreadable: LenzInvalidResponseError | undefined;
    const timedOut = (): Error => {
      const err = job.timedOut(last);
      return err instanceof LenzError ? withUnreadableCause(err, unreadable) : err;
    };
    for (let poll = 0; ; poll++) {
      const budget = deadline - Date.now();
      if (budget <= 0 && poll > 0) throw timedOut();
      let current: T | null = null;
      let statedWaitMs = 0;
      let body: unknown = NOT_READ;
      try {
        body = await job.read({
          signals,
          optionHeaders,
          maxRetries: 0,
          timeoutMs: poll === 0 && budget <= 0 ? this.timeoutMs : Math.min(this.timeoutMs, budget),
        });
      } catch (exc) {
        rethrowIfCallerAbort(signals, exc);
        if (exc instanceof LenzError && !(exc instanceof LenzAPIError) && !isRateLimit(exc)) {
          throw exc;
        }
        if (!isPollableError(exc)) throw exc;
        unreadable = exc instanceof LenzInvalidResponseError ? exc : undefined;
        const retryAfter = (exc as { retryAfter?: unknown } | null | undefined)?.retryAfter;
        if (typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter > 0) {
          statedWaitMs = Math.min(retryAfter, MAX_RETRY_AFTER_SLEEP) * 1000;
        }
      }
      if (body !== NOT_READ) {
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
              // Swallow callback errors.
            }
          }
        }
        throwIfAborted(signals);
        if (currentStatus === "completed") return current;
        if (currentStatus === "failed" || currentStatus === "cancelled") {
          if (job.returnOnFailedOrCancelled) return current;
          throw job.failed(current);
        }
      }
      throwIfAborted(signals);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timedOut();
      await sleep(
        Math.min(Math.max(reviewPollMs(current ?? last), statedWaitMs), remaining),
        signals,
      );
    }
  }

  private log(level: keyof LenzLogger, message: string): void {
    try {
      const out: unknown = this.logger?.[level]?.(message);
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
      // Never let a logger break a call.
    }
  }

  private async _cancellingOnAbort<T>(
    enabled: boolean,
    call: Call,
    kind: AbortCancelKind,
    liveId: () => string | null,
    run: () => Promise<T>,
    runId?: string,
  ): Promise<T> {
    if (!enabled) return run();
    try {
      return await run();
    } catch (exc) {
      if (exc instanceof LenzAbortError && firedSignal(call.signals)) {
        const id = liveId();
        if (id) await this._cancelAfterAbort(kind, id, call, runId);
      }
      throw exc;
    }
  }

  private async _cancelAfterAbort(
    kind: AbortCancelKind,
    id: string,
    call: Call,
    runId?: string,
  ): Promise<void> {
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
    try {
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
    } finally {
      clearTimeout(timer);
      budget.abort();
    }
  }

  private async _cancelOne(
    kind: AbortCancelKind,
    id: string,
    transport: Partial<SendOptions>,
    runId?: string,
  ): Promise<string | null> {
    if (kind === "review") {
      const out = await this._cancelReview(id, transport, runId);
      const isContinuation = runId !== undefined && runId !== id;
      const status = isContinuation ? (out.continuation?.status ?? out.status) : out.status;
      return status === "cancelled" ? null : String(status);
    }
    const out = await this._cancelCheck(id, transport);
    return out.status === "cancelled" ? null : String(out.status);
  }

  // ── HTTP transport ──

  /** Internal: dispatch an HTTP call with auth, version guard, and retries. */
  async request<T>(opts: SendOptions): Promise<T> {
    try {
      return await this._send<T>(opts);
    } catch (exc) {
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
    const deadlineAt = opts.deadlineAt;
    const fits = (ms: number): boolean => deadlineAt === undefined || Date.now() + ms < deadlineAt;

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
            redirect: "manual",
          });
        } catch (exc) {
          clearTimeout(timer);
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
          let text = "";
          try {
            text = await response.text();
          } catch {
            // Redirect already known.
          } finally {
            clearTimeout(timer);
          }
          rethrowIfCallerAbort(signals);
          throw invalidResponse(opts.method, opts.path, response, text, undefined, "redirect");
        }
        const served = response.headers.get("X-Lenz-API-Version")?.trim() ?? "";
        if (served && served !== API_VERSION && response.status < 400) {
          let rawBody = "";
          try {
            rawBody = await response.text();
          } catch {
            // Version already known.
          } finally {
            clearTimeout(timer);
          }
          rethrowIfCallerAbort(signals);
          let sentBody: Record<string, unknown> | null = null;
          try {
            const parsed: unknown = JSON.parse(rawBody);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              sentBody = parsed as Record<string, unknown>;
            }
          } catch {
            // Not JSON.
          }
          const err = new LenzApiVersionError({
            message: `The API answered ${served}; this SDK reads ${API_VERSION} only.`,
            cause: `The response carries X-Lenz-API-Version: ${served}.`,
            fix: "Upgrade or align your SDK version with the server's API protocol.",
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
              value: { data: bytes, response, headers: response.headers } as unknown as T,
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
            throw bodyLost(opts.method, opts.path, response, exc);
          } finally {
            clearTimeout(timer);
          }
          if (text.trim() === "") {
            throw invalidResponse(opts.method, opts.path, response, text, undefined, "empty");
          }
          let value: unknown;
          try {
            value = JSON.parse(text);
          } catch (exc) {
            throw invalidResponse(opts.method, opts.path, response, text, exc);
          }
          if (value === null || typeof value !== "object" || Array.isArray(value)) {
            throw invalidResponse(opts.method, opts.path, response, text, undefined, "not_object");
          }
          setRaw(value, text, response);
          return { done: true, value: value as T };
        }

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
        } finally {
          clearTimeout(timer);
        }
        const err = mapResponseToError(response.status, rawBody, headersOf(response));
        err.servedVersion = served;
        throw err;
      } finally {
        clearTimeout(timer);
        link.unlink();
      }
    };

    for (let attempt = 0; ; attempt++) {
      throwIfAborted(signals);
      const outcome = await once(attempt);
      if (outcome.done) return outcome.value;
      await sleep(outcome.pauseMs, signals);
    }
  }
}
