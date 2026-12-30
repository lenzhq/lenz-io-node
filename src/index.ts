/**
 * Official Node SDK for the Lenz Accuracy Verification API (`2027-02-01`).
 *
 *     npm install lenz-io
 *
 * Three primary API surfaces (`review`, `extract`, `check`) across six
 * verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) using
 * the unified verdict scale (`Supported | Partly supported | Partly contradicted | Contradicted | Insufficient evidence | Not checked`):
 *
 * - `review` / `reviewFile` — check a whole document, URL, image, or audio
 *   recording in one async call; returns unified `findings[]`, `unchecked[]`,
 *   and `suggestion` (`rewrite` and `edits`).
 * - `extract` / `extractFile` — pull checkable statements (`statements[]` with
 *   `{ statement, positions }`) out of text, a URL, or an uploaded file.
 * - `check` — run `fact` or `citation` on 1 to 20 statements and get back
 *   `findings[]`.
 *
 * ```ts
 * import { Lenz, isFlagged } from "lenz-io";
 * const client = new Lenz(); // reads LENZ_API_KEY
 *
 * // 1. Review a draft end-to-end (/review -> review.findings)
 * const review = await client.reviewAndWait({ text: draft, maxChecks: 30, suggestEdits: true });
 * for (const f of review.findings) {
 *   if (isFlagged(f)) {
 *     console.log(f.verifier, f.triage, f.verdict, f.statement, f.suggestion?.rewrite);
 *   }
 * }
 *
 * // 2. Or compose /extract + /check in your own pipeline
 * const extracted = await client.extract({ text: draft, locate: true });
 * const check = await client.checkAndWait({
 *   verifier: "fact",
 *   items: extracted.statements.slice(0, 20),
 *   suggestEdits: true,
 * });
 * ```
 */

export { API_VERSION, DEFAULT_BASE_URL, Lenz } from "./client.js";
export type { ClientCopyOptions, LenzLogger, LenzOptions } from "./client.js";

export {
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
  LenzNotFoundError,
  LenzPipelineError,
  LenzQuotaExceededError,
  LenzRateLimitError,
  LenzRequestTimeoutError,
  LenzTimeoutError,
  LenzUpstreamUnavailableError,
  LenzValidationError,
  LenzWebhookSignatureError,
  MAX_RETRY_AFTER_SLEEP,
  CheckFailedError,
  CheckTimeoutError,
  ReviewFailedError,
  ReviewTimeoutError,
  USAGE_ERROR_CODES,
  mapResponseToError,
} from "./errors.js";
export type { UsageErrorCode } from "./errors.js";

export {
  LenzWebhooks,
  SIGNATURE_HEADER,
  DEFAULT_REPLAY_WINDOW_SECONDS,
  verifySignature,
  verifySignatureAsync,
  isEvent,
} from "./webhooks.js";
export { VERDICT_TRIAGE, isFlagged, isInsufficientEvidence, triageForVerdict } from "./verdicts.js";
export type {
  LenzWebhooksOptions,
  CertificateTimestamped,
  CertificateWithdrawn,
  CheckCancelled,
  CheckCompleted,
  CheckEvent,
  CheckEventBase,
  CheckFailed,
  ReviewCancelled,
  ReviewCompleted,
  ReviewContinuationCancelled,
  ReviewContinuationCompleted,
  ReviewContinuationEvent,
  ReviewContinuationEventBase,
  ReviewContinuationFailed,
  ReviewEvent,
  ReviewEventBase,
  ReviewFailed,
  WebhookEvent,
  WebhookEventBase,
  WebhookEventKind,
  WebhookEventMap,
} from "./webhooks.js";

export type {
  CancelReviewOptions,
  Certificate,
  CertificateListPage,
  CertificateStatus,
  CertificateSummary,
  Check,
  CheckAndWaitOptions,
  CheckInput,
  CheckItemInput,
  CheckListPage,
  CheckListStatus,
  CheckOptions,
  CheckResult,
  CheckStatus,
  CheckSummary,
  CheckVerifierKind,
  CheckWebhookPayload,
  CitationCited,
  CitationDifference,
  CitationFindingDetail,
  CitationRecord,
  CitationRegistry,
  CitationSourcePage,
  Confidence,
  ConfidenceBand,
  ContinueReviewAndWaitOptions,
  ContinueReviewInput,
  ContinueReviewOptions,
  Coverage,
  CoverageReason,
  CoverageStatus,
  ExportReviewOptions,
  ExtractFileOptions,
  ExtractInput,
  ExtractResponse,
  ExtractResult,
  ExtractStatus,
  ExtractedStatement,
  FactFindingDetail,
  Failure,
  FailureClass,
  Finding,
  FindingStatus,
  FindingTriage,
  FindingVerdict,
  GetReviewOptions,
  ListCertificatesInput,
  ListCertificatesOptions,
  ListChecksInput,
  ListChecksOptions,
  ListReviewsOptions,
  MathFindingDetail,
  Position,
  RawBody,
  RequestOptions,
  ResponseMeta,
  Result,
  ResultMeta,
  Review,
  ReviewAndWaitOptions,
  ReviewContinuation,
  ReviewContinuationProgress,
  ReviewContinuationStatus,
  ReviewContinuationWebhookPayload,
  ReviewContinueAccepted,
  ReviewContinueResult,
  ReviewCredits,
  ReviewExport,
  ReviewExportFormat,
  ReviewFileAndWaitOptions,
  ReviewFileOptions,
  ReviewFinding,
  ReviewFull,
  ReviewInput,
  ReviewList,
  ReviewListItem,
  ReviewMetadataDifference,
  ReviewOptions,
  ReviewPolicy,
  ReviewRegistered,
  ReviewStarted,
  ReviewStatus,
  RunProgress,
  RunResult,
  RunStatus,
  RunWarning,
  Stats,
  SuggestedEditItem,
  Suggestion,
  SuppliedSource,
  TraceSource,
  TriageCounts,
  UncheckedItem,
  Usage,
  UsageCredits,
  UsageExtract,
  Verdict,
  VerifierKind,
  VisualFindingDetail,
  WaitOptions,
  WarrantyCertificate,
} from "./types.js";

export { VERSION } from "./_version.js";
