/**
 * TypeScript types mirroring the canonical Lenz Public API (`2027-02-01`).
 *
 * Unified vocabulary across all six verifiers (`fact`, `citation`, `math`,
 * `visual`, `logic`, `reference`):
 *   - verdict    : "Supported" | "Partly supported" | "Partly contradicted" | "Contradicted" | "Insufficient evidence" | "Not checked"
 *   - triage     : "ok" | "review" | "fix" | "not_checked" (1-to-1 with verdict)
 *   - confidence : "high" | "medium" | "low" | null
 */

export interface SuppliedSource {
  /** Full text content of the source document. */
  text: string;
  /** Canonical source URL. */
  url?: string;
  /** DOI identifier (e.g. `10.1038/s41586-020-2649-2`). */
  doi?: string;
  /** Legal citation string (case, statute, regulation). */
  cite?: string;
  /** Document title if known. */
  title?: string;
  /** Publication date (YYYY-MM-DD) if known. */
  published_date?: string;
  /** Alias for `published_date`. */
  publishedDate?: string;
}

/** A web source cited by a fact check finding. */
export interface TraceSource extends RawBody {
  title: string;
  url: string;
  source_name: string;
}

/**
 * The part of an answer's body a result (or an object nested in one) was read
 * from, exactly as the API sent it.
 *
 * `raw` is a non-enumerable getter returning a fresh deep copy on every read.
 */
export interface RawBody {
  readonly raw?: Record<string, unknown>;
}

/**
 * The HTTP answer a top-level result was read from: its status (`202` for a
 * receipt, `200` for a read) and its headers (names in lower case).
 */
export interface ResponseMeta {
  readonly httpStatus?: number;
  readonly headers?: Record<string, string>;
  /** True when the server returned a stored idempotent replay without starting new work. */
  readonly idempotentReplayed?: boolean;
}

/**
 * {@link ResponseMeta} with `httpStatus` and `headers` required: what a
 * top-level call's result always carries.
 */
export interface ResultMeta {
  readonly httpStatus: number;
  readonly headers: Record<string, string>;
  /** True when the server returned a stored idempotent replay without starting new work. */
  readonly idempotentReplayed?: boolean;
}

/** A top-level call's result: `T` with {@link ResultMeta}. */
export type Result<T> = T & ResultMeta;

/**
 * Closed set of `coverage.status` values. Exported for exhaustive matching;
 * the field itself stays `string` so the SDK never rejects a future status.
 */
export type CoverageStatus = "covered" | "uncovered" | "pending_timestamp";

/** Closed set of `coverage.reasons` values — why a verdict is NOT covered. */
export type CoverageReason =
  | "plan"
  | "account"
  | "depth"
  | "verdict"
  | "quality"
  | "withdrawn"
  | "issue_failed";

/**
 * Whether a completed fact finding carries Lenz's warranty, for YOUR account.
 *
 * `currency` is ISO 4217 and `cap` / `aggregate` are integers in major units
 * (e.g. `10000` means ten thousand).
 */
export interface Coverage extends RawBody {
  status?: string;
  reasons?: string[];
  certificate_id?: string | null;
  certificate_url?: string | null;
  /** The date the verdict is warranted AS OF — the analysis time, not issue time. */
  as_of?: string | null;
  currency?: string;
  cap?: number;
  aggregate?: number;
  terms_version?: string;
}

/**
 * The signed warranty certificate, byte-identical to the public document at
 * `/certificate/<certificate_id>.json`.
 */
export interface Certificate extends RawBody, ResponseMeta {
  document_version?: number;
  certificate_id?: string;
  record_version?: string;
  payload?: Record<string, unknown>;
  leaf?: string;
  signature?: string | null;
  key_id?: string | null;
  anchors?: Record<string, unknown>;
  withdrawn_at?: string | null;
  keys_url?: string;
  verifier_url?: string;
}

/** Alias for {@link Certificate}: the signed Covered Verification warranty certificate document. */
export type WarrantyCertificate = Certificate;

/** Lifecycle status of a Covered Verification warranty certificate. */
export type CertificateStatus = "covered" | "pending_timestamp" | "withdrawn";

/** Summary of one Covered Verification warranty certificate returned by `GET /certificates`. */
export interface CertificateSummary extends RawBody {
  certificate_id: string;
  certificate_url: string;
  status: CertificateStatus;
  /** The warranted factual statement. */
  statement: string;
  /** Canonical verdict label recorded on the certificate (`"Supported"` or `"Contradicted"`). */
  verdict: "Supported" | "Contradicted";
  /** ISO-8601 timestamp when the warranted analysis was completed. */
  as_of: string;
  /** ISO-8601 timestamp when the certificate was issued. */
  issued_at: string;
  /** ISO-8601 timestamp when the qualified RFC 3161 timestamp landed; `null` while pending. */
  timestamped_at: string | null;
  /** ISO-8601 timestamp when the verdict was withdrawn, or `null` while live. */
  withdrawn_at: string | null;
  /** Originating review id when the certificate came from a `/review` run; `null` otherwise. */
  review_id: string | null;
  /** Originating check id when the certificate came from a `/check` run; `null` otherwise. */
  check_id: string | null;
  currency: string;
  cap: number;
  aggregate: number;
  terms_version: string;
}

/** Paginated list of warranty certificates returned by `GET /certificates`. */
export interface CertificateListPage extends RawBody, ResponseMeta {
  items: CertificateSummary[];
  total: number;
  page: number;
  page_size: number;
}

/** Filter and pagination options for `client.listCertificates()`. */
export interface ListCertificatesInput extends RequestOptions {
  /** 1-indexed page number (default 1). */
  page?: number;
  /** Results per page, 1 to 100 (default 20). */
  pageSize?: number;
  /** Filter by certificate status (`"covered"`, `"pending_timestamp"`, or `"withdrawn"`). */
  status?: CertificateStatus;
  /** Filter to certificates originating from a `/review` run. */
  reviewId?: string;
  /** Filter to certificates originating from a `/check` run. */
  checkId?: string;
  /** Filter to certificates issued on or after this ISO-8601 timestamp. */
  createdAfter?: string;
}

/** Alias for {@link ListCertificatesInput}. */
export type ListCertificatesOptions = ListCertificatesInput;

// ── Extract (`POST /extract`, `POST /extract/file`) ──

/**
 * Outcome of an `extract` / `extractFile` call:
 * - `ready` — checkable statements were found (and matched `focus`, if given).
 * - `no_checkable_claim` — the input contains no verifiable factual statement.
 * - `no_match` — statements were found, but none fell within `focus`.
 */
export type ExtractStatus = "ready" | "no_checkable_claim" | "no_match";

/**
 * One place in the submitted text (`start`..`end` in Unicode code points, `end`
 * exclusive). Slice in JavaScript via `Array.from(text).slice(start, end).join("")`.
 * Both offsets are `null` for URL or file inputs; `text` carries the passage.
 */
export interface Position extends RawBody {
  start: number | null;
  end: number | null;
  text: string | null;
}

/** One statement extracted from a document (`extract` / `extractFile`). */
export interface ExtractedStatement extends RawBody {
  statement: string;
  positions?: Position[] | null;
}

/** Response from `POST /api/v1/extract` and `POST /api/v1/extract/file`. */
export interface ExtractResult extends RawBody, ResponseMeta {
  status?: ExtractStatus;
  /** Statements found in the input, most check-worthy first; `[]` when none. */
  statements: ExtractedStatement[];
  presumed_intent?: string;
  original_input?: string;
  /** Output language code (ISO 639-1, e.g. `"en"`, `"de"`), never `"auto"`. */
  language?: string;
}

/** Alias for {@link ExtractResult}. */
export type ExtractResponse = ExtractResult;

/** Input for `client.extract(input, options?)`. */
export interface ExtractInput {
  /**
   * Text to extract verifiable statements from, or a single public `http(s)` URL
   * (web page, Google Doc, direct PDF URL, YouTube video, direct image, or direct audio).
   */
  text: string;
  /**
   * Optional surrounding text for disambiguation only (1 to 1,500 Unicode characters
   * after trimming). Not supported when `text` is a URL or on `extractFile`.
   */
  context?: string | null;
  /** Output language (ISO 639-1), or `"auto"` for the input's language. Omit for English. */
  language?: string;
  /** Narrow the result to statements matching this focus (at most 300 characters). */
  focus?: string;
  /** Keep only statements traced back to the input and populate `positions`. */
  locate?: boolean;
  /** Send an `Idempotency-Key` header (default `true`). */
  idempotency?: boolean;
  /** Explicit `Idempotency-Key` header. Wins over `idempotency`. */
  idempotencyKey?: string;
}

/** Options for `client.extractFile(file, options?)` (`POST /api/v1/extract/file`). */
export interface ExtractFileOptions extends RequestOptions {
  /** Filename (e.g. `"report.docx"`, `"paper.pdf"`, `"chart.png"`, `"recording.mp3"`). */
  filename?: string;
  /** Output language (ISO 639-1, or `"auto"`). */
  language?: string;
  /** Narrow the result to statements matching this focus (at most 300 characters). */
  focus?: string;
  /** Populate passage positions (`positions[i].text`). */
  locate?: boolean;
  /** First PDF page to read (1-indexed, inclusive, 1–300; PDF files only). */
  startPage?: number;
  /** Last PDF page to read (1-indexed, inclusive, 1–300; PDF files only). */
  endPage?: number;
  /** Send an `Idempotency-Key` header (default `true`). */
  idempotency?: boolean;
  /** Explicit `Idempotency-Key` header. Wins over `idempotency`. */
  idempotencyKey?: string;
}

// ── Usage (`GET /me/usage`) ──

/** The account's unified check balance (wire key `credits`). */
export interface UsageCredits extends RawBody {
  total: number;
  used: number;
  remaining: number;
  /** Non-expiring checks from signup/invitation grants and top-ups. */
  extra: number;
  resets_at: string | null;
}

/** Daily `/extract` rate-limit counter. */
export interface UsageExtract extends RawBody {
  calls_today: number;
  daily_limit: number;
  unlimited: boolean;
}

/** Returned by `GET /me/usage` — the account's check balance and per-action prices. */
export interface Usage extends RawBody, ResponseMeta {
  /** Stable plan slug — `"free" | "plus" | "pro" | "scale"`. */
  plan: string;
  /** Human-readable plan display name (e.g. `"Pro"`). */
  plan_label: string;
  /** Unified check balance (wire field name `credits`). */
  credits: UsageCredits;
  /** Checks per action, keyed by capability name (`fact`, `citation`, `math`, `visual`, `logic`, `reference`, `extract`). */
  costs: Record<string, number>;
  extract: UsageExtract;
  /** Whether this key has a webhook signing secret provisioned. */
  has_webhook_secret?: boolean;
}

// ── Request & wait options ──

/** Per-call request options accepted by every client method. */
export interface RequestOptions {
  /** Stops the call (requests, retry sleeps, polls) and throws `LenzAbortError`. */
  signal?: AbortSignal;
  /** Timeout of ONE HTTP attempt, in ms (finite number > 0). */
  timeoutMs?: number;
  /** How many times a failed request is retried (whole number >= 0). */
  maxRetries?: number;
  /** Extra request headers merged over any `withOptions` copy headers (`null` removes). */
  headers?: Record<string, string | null | undefined>;
}

/** Options for waiting on an async run (`waitForReview`). */
export interface WaitOptions {
  /** Total wait deadline in milliseconds. Default 600,000 ms (10 min). `0` or less polls once. */
  timeoutMs?: number;
  /** Stops the wait and throws `LenzAbortError`. */
  signal?: AbortSignal;
  /** Extra headers sent on every poll request. */
  headers?: Record<string, string | null | undefined>;
  /** Cancel the run on the server when `signal` fires (default `false`). */
  cancelOnAbort?: boolean;
}

// ── Unified verdicts, verifiers, findings & failures ──

/**
 * Unified 5-verdict scale plus `"Not checked"`, shared across all six verifiers:
 *
 * - `"Supported"` → `triage: "ok"`
 * - `"Partly supported"` → `triage: "review"`
 * - `"Insufficient evidence"` → `triage: "review"` (includes citation `not_in_source`)
 * - `"Partly contradicted"` → `triage: "fix"` (includes citation `metadata_mismatch`)
 * - `"Contradicted"` → `triage: "fix"` (includes citation `quote_not_in_source`, `page_not_found`, `doi_not_found`)
 * - `"Not checked"` → `triage: "not_checked"`
 */
export type Verdict =
  | "Supported"
  | "Partly supported"
  | "Partly contradicted"
  | "Contradicted"
  | "Insufficient evidence"
  | "Not checked";

/** Alias for {@link Verdict} on a unified {@link Finding}. */
export type FindingVerdict = Verdict;

/** Confidence band. */
export type ConfidenceBand = "low" | "medium" | "high";

/** Alias for {@link ConfidenceBand}. */
export type Confidence = ConfidenceBand;

/** Which verifier produced a {@link Finding}. */
export type VerifierKind = "fact" | "citation" | "math" | "visual" | "logic" | "reference";

/** Standalone verifier kinds accepted by `POST /check` and `GET /checks`. */
export type CheckVerifierKind = "fact" | "citation";

/** Lifecycle status of an individual {@link Finding}. */
export type FindingStatus = "completed" | "failed";

/** Server-classified action bucket for a {@link Finding} (1-to-1 with {@link Verdict}). */
export type FindingTriage = "fix" | "review" | "ok" | "not_checked";

/** Five-value run-level result on `/review`, `GET /reviews`, `/check`, and `GET /checks`. */
export type RunResult = "clean" | "needs_review" | "issues_found" | "incomplete" | "unchecked";

/** Canonical lifecycle status of a review, review continuation, or check run. */
export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** Lifecycle status of a `/review` run. */
export type ReviewStatus = RunStatus;

/** Lifecycle status of a review continuation run. */
export type ReviewContinuationStatus = RunStatus;

/** Lifecycle status of a `/check` run. */
export type CheckStatus = RunStatus;

/** Canonical lifecycle status filter for `GET /checks` and `GET /reviews`. */
export type CheckListStatus = RunStatus;

/** Closed set of failure classes on a failed run or finding. */
export type FailureClass =
  | "upstream_unavailable"
  | "invalid_input"
  | "cancelled"
  | "internal"
  | (string & NonNullable<unknown>);

/** Failure details on a failed run or finding. */
export interface Failure extends RawBody {
  /** Machine-readable failure code (e.g. `no_checkable_claim`, `upstream_unavailable`, `internal`, `cancelled`). */
  code?: string | null;
  /** One sentence on what went wrong; `null` when absent. */
  detail?: string | null;
  failure_class: FailureClass;
  /** `true` when resubmitting the same input can succeed. */
  retryable: boolean;
  /** One sentence on what to do next. */
  hint: string | null;
  /** Documentation link explaining the failure class. */
  docs_url: string | null;
}

/** Net checks billed by a review, continuation, or check run (wire key `credits`). */
export interface ReviewCredits extends RawBody {
  charged: number;
}

/** One minimal span replacement in the draft (`start`..`end` in Unicode code points). */
export interface SuggestedEditItem extends RawBody {
  start: number;
  end: number;
  text: string;
  replacement: string;
}

/** Suggested fix for a flagged finding: a standalone `rewrite` and minimal span `edits`. */
export interface Suggestion extends RawBody {
  rewrite: string | null;
  edits: SuggestedEditItem[];
}

/** Fact-verifier (`verifier === "fact"`) sources, report link, and warranty status. */
export interface FactFindingDetail extends RawBody {
  /** Web sources examined for this statement. */
  sources: TraceSource[];
  /** Number of web sources examined while researching this statement; `null` when not recorded. */
  sources_researched?: number | null;
  /** Address of the full report on lenz.io, or `null` when no full report was generated. */
  url: string | null;
  /** Owner-only warranty state on a completed fact finding; `null` or absent otherwise. */
  coverage?: Coverage | null;
}

/** What the draft cited on a citation {@link Finding}. */
export interface CitationCited extends RawBody {
  reference: string | null;
  url: string | null;
  doi: string | null;
  quotes: string[];
}

/** The source page Lenz read on a citation {@link Finding}. */
export interface CitationSourcePage extends RawBody {
  url: string | null;
  title: string | null;
  published_date: string | null;
  language: string | null;
  version: "published" | "accepted" | "submitted" | null;
  read: "full" | "partial" | "not_found" | "none" | null;
}

/** A DOI's record in the bibliographic registry. */
export interface CitationRecord extends RawBody {
  title: string | null;
  authors: string[];
  year: number | null;
  journal: string | null;
}

/** Alias for {@link CitationRecord}. */
export type ReviewRegistered = CitationRecord;

/** One way the reference differs from the registry's record. */
export interface CitationDifference extends RawBody {
  field: "title" | "authors" | "year" | "journal";
  cited: string | null;
  registered: string | null;
}

/** Alias for {@link CitationDifference}. */
export type ReviewMetadataDifference = CitationDifference;

/** Bibliographic registry record and any differences against what the draft cited. */
export interface CitationRegistry extends RawBody {
  registered: CitationRecord | null;
  differences: CitationDifference[];
}

/** Citation-verifier (`verifier === "citation"`) source and registry details. */
export interface CitationFindingDetail extends RawBody {
  cited: CitationCited;
  source: CitationSourcePage;
  reason: string | null;
  snippet: string | null;
  missing_quote: string | null;
  registry: CitationRegistry;
  hint: string | null;
}

/** Math-verifier (`verifier === "math"`) reported vs. computed values. */
export interface MathFindingDetail extends RawBody {
  reported: string | null;
  computed: string | null;
  difference: string | null;
  kind?: string | null;
}

/** Visual-verifier (`verifier === "visual"`) exhibit vs. prose details. */
export interface VisualFindingDetail extends RawBody {
  figure_label: string | null;
  figure_value: string | null;
  prose_claim: string | null;
}

/** One verification finding produced by running a verifier on a statement. */
export interface Finding extends RawBody {
  /** Stable opaque identifier (`itm_...`) within the parent review; pass in `itemIds` on `continueReview`. */
  item_id?: string | null;
  /** 0-based position of this finding in the returned `findings` array. */
  index: number;
  verifier: VerifierKind;
  status: FindingStatus;
  /** Server-classified action bucket (`"fix" | "review" | "ok" | "not_checked"`). */
  triage: FindingTriage | null;
  statement: string | null;
  positions: Position[] | null;
  verdict: Verdict | null;
  confidence: ConfidenceBand | null;
  rationale: string | null;
  suggestion: Suggestion | null;
  fact: FactFindingDetail | null;
  citation: CitationFindingDetail | null;
  math?: MathFindingDetail | null;
  visual?: VisualFindingDetail | null;
  failure: Failure | null;
}

/** Alias for {@link Finding}. */
export type ReviewFinding = Finding;

/**
 * One item found in the document that was not checked (past `maxChecks` or
 * stopped early). Check all remaining items with `client.continueReview(reviewId)`,
 * or specific ones via `itemIds`.
 */
export interface UncheckedItem extends RawBody {
  /** Stable opaque identifier (`itm_...`) within the parent review; pass in `itemIds` on `continueReview`. */
  item_id: string | null;
  verifier: VerifierKind;
  statement: string;
  citation: string | null;
  positions: Position[];
}

/** Live progress snapshot of an in-flight `/review` or `/check` run; `null` once terminal. */
export interface RunProgress extends RawBody {
  message: string;
  completed: number;
  total: number | null;
}

/** Counts of findings per server triage bucket on {@link Stats}. */
export interface TriageCounts extends RawBody {
  fix: number;
  review: number;
  ok: number;
  not_checked: number;
}

/** Unified run-level summary counters on `/review`, `GET /reviews`, `/check`, and `GET /checks`. */
export interface Stats extends RawBody {
  /** Counts of findings per server triage bucket (`fix`, `review`, `ok`, `not_checked`). */
  triage?: TriageCounts | null;
  /** Total statements and citations completed. */
  completed: number;
  /** Checks that failed before reaching a verdict. */
  failed: number;
  /** Additional statements or citations found past the configured check budget. */
  unchecked: number;
  /** Distinct sources consulted during research, or `null` when unavailable. */
  sources: number | null;
  /** Distinct source domains consulted during research, or `null` when unavailable. */
  domains: number | null;
}

/** Non-fatal run warning emitted on `/review` and `/check`. */
export interface RunWarning extends RawBody {
  code: string;
  verifier: VerifierKind | (string & NonNullable<unknown>) | null;
  message: string;
}

// ── Review (`POST /review`, `POST /review/file`, `GET /reviews*`, `/continue`, `/cancel`, `/export`) ──

/** Resolved run configuration echoed on reviews. */
export interface ReviewPolicy extends RawBody {
  /** Maximum number of checks across all enabled verifiers (`null` when uncapped). */
  max_checks?: number | null;
  /** Verifiers enabled for this review. */
  verifiers?: VerifierKind[];
  /** Whether suggested rewrites and positioned edits are generated for flagged findings. */
  suggest_edits: boolean;
}

/** Item counters for one continuation run. */
export interface ReviewContinuationProgress extends RawBody {
  total: number;
  completed: number;
  failed: number;
  remaining: number;
}

/** Status and progress of one continuation run on a review. */
export interface ReviewContinuation extends RawBody {
  /** Identifier of this run. Pass as `runId` to `getReview` or `cancelReview`. */
  run_id: string;
  status: ReviewContinuationStatus;
  progress: ReviewContinuationProgress;
  credits: ReviewCredits;
  failure?: Failure | null;
}

/** Receipt `client.continueReview` returns when a continuation run starts (HTTP 202). */
export interface ReviewContinueAccepted extends RawBody, ResponseMeta {
  review_id: string;
  continuation: ReviewContinuation;
  poll_after_seconds?: number | null;
  /** `true` when a 409 `idempotency_conflict` naming the continuation run settled the call. */
  readonly settledByConflict?: boolean;
}

/**
 * Return value of `client.continueReview`: full {@link ReviewFull} (HTTP 200)
 * when nothing eligible remains, or {@link ReviewContinueAccepted} (HTTP 202)
 * when a continuation run starts. Narrow with `"findings" in res`.
 */
export type ReviewContinueResult = ReviewContinueAccepted | ReviewFull;

/** Options for `client.continueReview(reviewId, options?)`. */
export interface ContinueReviewOptions extends RequestOptions {
  /** `item_id` values (`itm_...`, up to 200) to run. Cannot be combined with `verifiers`. */
  itemIds?: readonly string[];
  /** Snake_case alias for `itemIds`. */
  item_ids?: readonly string[];
  /** Subset of verifiers to continue. Cannot be combined with `itemIds`. */
  verifiers?: readonly VerifierKind[];
  /** Cap on checks in this continuation (integer `>= 1`). Omit to run all eligible items. */
  maxChecks?: number;
  /** Snake_case alias for `maxChecks`. */
  max_checks?: number;
  /** Send an `Idempotency-Key` header (default `true`). */
  idempotency?: boolean;
  /** Explicit `Idempotency-Key` header. Wins over `idempotency`. */
  idempotencyKey?: string;
  /** Snake_case alias for `idempotencyKey`. */
  idempotency_key?: string;
}

/** Alias for {@link ContinueReviewOptions}. */
export type ContinueReviewInput = ContinueReviewOptions;

/** Options for `client.continueReviewAndWait(reviewId, options?)`. */
export interface ContinueReviewAndWaitOptions extends ContinueReviewOptions {
  /** Deadline for the wait in milliseconds. Default 600,000 ms (10 min). */
  timeoutMs?: number;
  /** Called with the review on every poll whose body changed. */
  onUpdate?: (review: ReviewFull) => void;
  /** Cancel only this continuation on the server when `signal` fires (default `false`). */
  cancelOnAbort?: boolean;
}

/** Options for `client.cancelReview(reviewId, options?)`. */
export interface CancelReviewOptions extends RequestOptions {
  /** Cancel only this run: the review's own id, or a continuation's `run_id`. */
  runId?: string;
  /** Snake_case alias for `runId`. */
  run_id?: string;
}

/** Wire payload for `review.continuation.*` webhooks. */
export interface ReviewContinuationWebhookPayload extends RawBody {
  event:
    | "review.continuation.completed"
    | "review.continuation.failed"
    | "review.continuation.cancelled";
  event_id: string;
  review_id: string;
  run_id: string;
  status: "completed" | "failed" | "cancelled";
  continuation: ReviewContinuation;
  review: ReviewFull;
  attempt: number;
  delivered_at: string;
}

/** Full review returned by `GET /reviews/{review_id}`, `reviewAndWait`, and `review.*` webhooks. */
export interface ReviewFull extends RawBody, ResponseMeta {
  review_id: string;
  status: ReviewStatus;
  /** `null` until terminal. Five-value run result. */
  result: RunResult | null;
  created_at: string;
  completed_at: string | null;
  /** Resolved output language code (ISO 639-1). */
  language: string;
  policy: ReviewPolicy;
  /** Live progress while the review is running; `null` once terminal. */
  progress?: RunProgress | null;
  /** Unified run-level counters across all verifiers. */
  stats: Stats;
  /** Non-fatal warnings recorded during the review. */
  warnings?: RunWarning[];
  credits: ReviewCredits;
  /** Suggested seconds before polling again; `null` once terminal. */
  poll_after_seconds: number | null;
  /** Unified findings across all verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`). */
  findings: Finding[];
  /** Items found past `maxChecks` or left unchecked when the review stopped early; `null` until read. */
  unchecked?: UncheckedItem[] | null;
  /** Active or most recent continuation run (or the one selected by `runId`); `null` if never continued. */
  continuation?: ReviewContinuation | null;
  /** Enabled verifiers whose discovery did not finish before the review stopped. */
  pending_verifiers?: VerifierKind[];
  /** Set on `failed`. */
  failure: Failure | null;
}

/** Alias for {@link ReviewFull}. */
export type Review = ReviewFull;

/** One item in `GET /reviews` (`listReviews` / `listAllReviews`). */
export interface ReviewListItem extends RawBody {
  review_id: string;
  status: ReviewStatus;
  result: RunResult | null;
  created_at: string;
  completed_at: string | null;
  language: string;
  policy: ReviewPolicy;
  stats: Stats;
  credits: ReviewCredits;
  failure: Failure | null;
}

/** Paginated response from `GET /reviews`. */
export interface ReviewList extends RawBody, ResponseMeta {
  items: ReviewListItem[];
  total: number;
  page: number;
  page_size: number;
}

/** Options for `listReviews` and `listAllReviews`. */
export interface ListReviewsOptions extends RequestOptions {
  /** 1-indexed page number (default 1). */
  page?: number;
  /** Results per page, 1 to 100 (default 20). */
  pageSize?: number;
  /** Filter by run status (`"queued"`, `"running"`, `"completed"`, `"failed"`, or `"cancelled"`). */
  status?: CheckListStatus;
  /** Filter to reviews created on or after this ISO-8601 timestamp. */
  createdAfter?: string;
}

/** The `POST /review` and `POST /review/file` receipt (`status` is always `"queued"`). */
export interface ReviewStarted extends RawBody, ResponseMeta {
  review_id: string;
  status: "queued";
  /** For `.docx` uploads, `true` when the original file was stored for in-place annotation on export. */
  kept?: boolean;
  /** `true` when a 409 `idempotency_conflict` naming the review settled the call. */
  readonly settledByConflict?: boolean;
}

/** Input for `client.review(input, options?)` and `client.reviewAndWait(input, opts?)`. */
export interface ReviewInput {
  /**
   * Plain text draft (up to 150,000 characters), or a single public `http(s)` URL
   * (web page, Google Doc, direct PDF URL, YouTube video, direct image, or direct audio).
   */
  text: string;
  /**
   * Optional surrounding text for disambiguation only (1 to 1,500 Unicode characters
   * after trimming). Not supported when `text` is a URL or on `reviewFile`.
   */
  context?: string | null;
  /** Optional cap on total checks across all verifiers (integer `>= 1`; omit to check everything). */
  maxChecks?: number;
  /** Snake_case alias for `maxChecks` (integer `>= 1`). */
  max_checks?: number;
  /** Optional subset of verifiers to run. Omit to run all applicable verifiers. */
  verifiers?: VerifierKind[];
  /** Return minimal span replacements (`finding.suggestion.edits`) for flagged findings. */
  suggestEdits?: boolean;
  /** Output language (ISO 639-1, or `"auto"`). Omit for English. */
  language?: string;
  /** Webhook URL (`""` disables webhooks for this review; omit or `null` for account default). */
  webhookUrl?: string | null;
  /** Visibility of full fact reports (`"private"` default, or `"unlisted"`). */
  visibility?: "private" | "unlisted";
  /** Send an `Idempotency-Key` header (default `true`). */
  idempotency?: boolean;
  /** Explicit `Idempotency-Key` header. Wins over `idempotency`. */
  idempotencyKey?: string;
  /** Full-text reference documents supplied by the caller. */
  supplied_sources?: SuppliedSource[];
  /** Alias for `supplied_sources`. */
  suppliedSources?: SuppliedSource[];
  /** URLs, DOIs, or bare domains (up to 20) excluded from fact-check web search evidence. */
  excludeSources?: string[] | null;
  /** Snake_case alias for `excludeSources`. */
  exclude_sources?: string[] | null;
}

/** Alias for {@link ReviewInput}. */
export type ReviewOptions = ReviewInput;

/** Options for `client.getReview(reviewId, opts?)`. */
export interface GetReviewOptions {
  /** Filter `findings[]` to the given triage buckets (`"fix"`, `"review"`, `"ok"`, `"not_checked"`). */
  triage?: readonly FindingTriage[];
  /** Continuation run to report in `review.continuation` (its `run_id`). */
  runId?: string;
  /** Snake_case alias for `runId`. */
  run_id?: string;
}

/** Options for `client.reviewAndWait(input, opts?)`. */
export interface ReviewAndWaitOptions {
  /** Wait deadline in milliseconds, started after the submit. Default 600,000 ms (10 min). */
  timeoutMs?: number;
  /** Called with the review on every poll whose body changed. */
  onUpdate?: (review: ReviewFull) => void;
  /** Stops the submit, every poll, and every sleep. */
  signal?: AbortSignal;
  /** Extra headers sent on every request of the call. */
  headers?: Record<string, string | null | undefined>;
  /** Retries of the submit (whole number >= 0). */
  maxRetries?: number;
  /** Cancel the review on the server when `signal` fires after acceptance (default `false`). */
  cancelOnAbort?: boolean;
}

/** Options for `client.reviewFile(file, options?)` (`POST /api/v1/review/file`). */
export interface ReviewFileOptions extends RequestOptions {
  /** Filename (e.g. `"report.docx"`, `"paper.pdf"`, `"chart.png"`, `"recording.mp3"`). */
  filename?: string;
  /** Output language (ISO 639-1, or `"auto"`). */
  language?: string;
  /** Optional cap on total checks across all verifiers (integer `>= 1`; omit to check everything). */
  maxChecks?: number;
  /** Snake_case alias for `maxChecks` (integer `>= 1`). */
  max_checks?: number;
  /** Optional subset of verifiers to run. Omit to run all six verifiers. */
  verifiers?: VerifierKind[];
  /** Return minimal span replacements (`finding.suggestion.edits`) for flagged findings. */
  suggestEdits?: boolean;
  /** First PDF page to read (1-indexed, inclusive, 1–300; PDF files only). */
  startPage?: number;
  /** Last PDF page to read (1-indexed, inclusive, 1–300; PDF files only). */
  endPage?: number;
  /** Full-text source documents supplied by the caller. */
  suppliedSources?: SuppliedSource[];
  /** Alias for `suppliedSources`. */
  supplied_sources?: SuppliedSource[];
  /** URLs, DOIs, or bare domains (up to 20) excluded from fact-check web search evidence. */
  excludeSources?: string[] | null;
  /** Snake_case alias for `excludeSources`. */
  exclude_sources?: string[] | null;
  /** Webhook URL for `review.*` notifications. */
  webhookUrl?: string;
  /** Visibility of full fact reports (`"private"` default, or `"unlisted"`). */
  visibility?: "private" | "unlisted";
  /** Send an `Idempotency-Key` header (default `true`). */
  idempotency?: boolean;
  /** Explicit `Idempotency-Key` header. Wins over `idempotency`. */
  idempotencyKey?: string;
}

/** Options for `client.reviewFileAndWait(file, options?)`. */
export interface ReviewFileAndWaitOptions extends Omit<ReviewFileOptions, "webhookUrl"> {
  /** Deadline for the wait in milliseconds. Default 600,000 ms (10 min). */
  timeoutMs?: number;
  /** Progress callback called on intermediate updates. */
  onProgress?: (review: ReviewFull) => void;
  /** Callback called with the full review on every poll whose body changed. */
  onUpdate?: (review: ReviewFull) => void;
  /** Cancel the review on the server if the wait times out. */
  cancelOnTimeout?: boolean;
  /** Cancel the review on the server when `signal` fires. */
  cancelOnAbort?: boolean;
}

export type ReviewExportFormat = "docx" | "pdf" | (string & Record<never, never>);

export interface ExportReviewOptions extends RequestOptions {
  /** Export file format. Default `"docx"`. */
  format?: ReviewExportFormat;
}

export interface ReviewExport extends ResponseMeta {
  /** Raw binary bytes of the exported document. */
  data: Uint8Array;
  /** Suggested filename from Content-Disposition. */
  filename: string;
  /** MIME type from Content-Type header. */
  content_type: string;
  /** Export format requested (e.g. `"docx"`, `"pdf"`). */
  format: string;
  /** `"original"` if the uploaded file was annotated in-place, `"rebuilt"` if synthesized, or `null`. */
  source: string | null;
}

// ── Verifier check (`POST /check`, `GET /checks*`, `POST /checks/{id}/cancel`, `DELETE /checks/{id}`) ──

/**
 * One item passed to `client.check({ items })` or `client.check({ statements })`:
 * either a statement string, an {@link ExtractedStatement}, or a structured
 * statement / citation object.
 */
export type CheckItemInput =
  | string
  | ExtractedStatement
  | {
      statement: string;
      positions?: Position[] | null;
      context?: string | null;
      url?: string | null;
      doi?: string | null;
      cite?: string | null;
      quotes?: string[] | null;
      citedTitle?: string | null;
      cited_title?: string | null;
      citedAuthors?: string[] | null;
      cited_authors?: string[] | null;
      citedYear?: string | number | null;
      cited_year?: string | number | null;
      citedJournal?: string | null;
      cited_journal?: string | null;
      sourceText?: string | null;
      source_text?: string | null;
      publishedDate?: string | null;
      published_date?: string | null;
    };

/** Options for `client.check(options)` (`POST /api/v1/check`). */
export interface CheckOptions extends RequestOptions {
  /** Which verifier to run: `"fact"` (default) or `"citation"`. */
  verifier?: CheckVerifierKind;
  /** Statements or structured items to check (1 to 20). */
  items?: CheckItemInput[];
  /** Alias for `items` (1 to 20). */
  statements?: CheckItemInput[];
  /** Convenience for checking a single statement. */
  statement?: string;
  /** Populate `findings[].suggestion.rewrite` where a correction is established (`fact` only). */
  suggestEdits?: boolean;
  /** Snake_case alias for `suggestEdits`. */
  suggest_edits?: boolean;
  /** Brief entity/scope disambiguation (up to 1,000 chars, not evidence; `fact` only). */
  context?: string;
  /** Output language code (ISO 639-1, or `"auto"`). */
  language?: string;
  /** Visibility for fact reports (`"private"` or `"unlisted"`). */
  visibility?: "private" | "unlisted";
  /** Caller-supplied reference documents (up to 50). */
  suppliedSources?: SuppliedSource[];
  /** Snake_case alias for `suppliedSources`. */
  supplied_sources?: SuppliedSource[];
  /** URLs, DOIs, or bare domains (up to 20) excluded from search evidence (`fact` only). */
  excludeSources?: string[];
  /** Snake_case alias for `excludeSources`. */
  exclude_sources?: string[];
  /** Webhook URL for async checks. */
  webhookUrl?: string | null;
  /** Snake_case alias for `webhookUrl`. */
  webhook_url?: string | null;
  /** Wait for completion on the initial request when supported. */
  wait?: boolean;
  /** Send an `Idempotency-Key` header (default `true`). */
  idempotency?: boolean;
  /** Explicit `Idempotency-Key` header. */
  idempotencyKey?: string;
  /** Snake_case alias for `idempotencyKey`. */
  idempotency_key?: string;
}

/** Alias for {@link CheckOptions}. */
export type CheckInput = CheckOptions;

/** Options for `client.checkAndWait(options, waitOpts?)`. */
export interface CheckAndWaitOptions extends CheckOptions {
  /** Wait deadline in milliseconds, started after the submit. Default 600,000 ms (10 min). */
  timeoutMs?: number;
  /** Called with the check on intermediate polls. */
  onProgress?: (check: CheckResult) => void;
  /** Called with the check on every poll whose body changed. */
  onUpdate?: (check: CheckResult) => void;
  /** Cancel the check on the server when `signal` fires after acceptance (default `false`). */
  cancelOnAbort?: boolean;
}

/** Full `/check` resource returned by `POST /check`, `GET /checks/{id}`, `checkAndWait()`, and `cancelCheck()`. */
export interface CheckResult extends RawBody, ResponseMeta {
  check_id: string;
  verifier: CheckVerifierKind;
  status: CheckStatus;
  /** `null` until terminal. Five-value run result. */
  result: RunResult | null;
  created_at: string;
  completed_at: string | null;
  language: string;
  poll_after_seconds: number | null;
  /** Live progress while the check is running; `null` once terminal. */
  progress?: RunProgress | null;
  /** Unified run-level counters for this check. */
  stats: Stats;
  /** Non-fatal warnings recorded during the check. */
  warnings?: RunWarning[];
  credits: ReviewCredits;
  findings: Finding[];
  failure: Failure | null;
  /** `true` when a 409 `idempotency_conflict` naming the check settled the call. */
  readonly settledByConflict?: boolean;
}

/** Alias for {@link CheckResult}. */
export type Check = CheckResult;

/** Summary of one check returned by `GET /checks` (`client.listChecks()`). */
export interface CheckSummary extends RawBody {
  check_id: string;
  verifier: CheckVerifierKind;
  status: CheckListStatus;
  result: RunResult | null;
  created_at: string;
  completed_at: string | null;
  language: string;
  stats: Stats;
  credits: ReviewCredits;
  failure: Failure | null;
  purged: boolean;
}

/** Paginated response from `GET /checks` (`client.listChecks()`). */
export interface CheckListPage extends RawBody, ResponseMeta {
  items: CheckSummary[];
  total: number;
  page: number;
  page_size: number;
}

/** Filter and pagination options for `client.listChecks()`. */
export interface ListChecksInput extends RequestOptions {
  /** 1-indexed page number (default 1). */
  page?: number;
  /** Results per page, 1 to 100 (default 20). */
  pageSize?: number;
  /** Filter by verifier (`"fact"` or `"citation"`). */
  verifier?: CheckVerifierKind;
  /** Filter by status (`"queued"`, `"running"`, `"completed"`, `"failed"`, or `"cancelled"`). */
  status?: CheckListStatus;
  /** Filter to checks created on or after this ISO-8601 timestamp. */
  createdAfter?: string;
}

/** Alias for {@link ListChecksInput}. */
export type ListChecksOptions = ListChecksInput;

/** Wire payload for `check.completed` / `check.failed` / `check.cancelled` webhooks. */
export interface CheckWebhookPayload extends RawBody {
  event: "check.completed" | "check.failed" | "check.cancelled";
  event_id: string;
  check_id: string;
  status: "completed" | "failed" | "cancelled";
  check: CheckResult;
  attempt: number;
  delivered_at: string;
}
