/**
 * Official Node SDK for the Lenz Accuracy Verification API.
 *
 *     npm install lenz-io
 *
 * Check the facts, figures, and citations in your work. Three primary API
 * surfaces (`review`, `extract`, `check`) across six verifiers (`fact`,
 * `citation`, `math`, `visual`, `logic`, `reference`):
 *
 * - `review` / `reviewFile` — check a whole document, URL, image, or audio
 *   recording in one async call; returns unified `findings[]`, `unchecked[]`,
 *   and `suggestion` (`rewrite` and `edits`).
 * - `extract` / `extractFile` — pull checkable statements (`statements[]` with
 *   `{ statement, positions }`) out of text, a URL, or an uploaded file.
 * - `check` — run a specific verifier (`fact`, `citation`, `math`, or `logic`)
 *   on 1 to 20 statements and get back `findings[]`.
 *
 * ```ts
 * import { Lenz, isFlagged } from 'lenz-io';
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
 *   verifier: 'fact',
 *   items: (extracted.statements ?? []).slice(0, 20),
 *   suggestEdits: true,
 * });
 * ```
 *
 * Legacy endpoints (`assess`, `verify`, `verifyBatch`, `citecheck`) remain
 * supported for backward compatibility. See https://lenz.io/api/v1/docs/ for
 * the full API reference.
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
  LenzNeedsInputError,
  LenzNotFoundError,
  LenzPipelineError,
  LenzQuotaExceededError,
  LenzRateLimitError,
  LenzRequestTimeoutError,
  LenzTimeoutError,
  LenzUpstreamUnavailableError,
  LenzValidationError,
  LenzVerificationNotReadyError,
  LenzWebhookSignatureError,
  MAX_RETRY_AFTER_SLEEP,
  CitecheckFailedError,
  CitecheckTimeoutError,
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
export { hasScore, isFlagged, isNoPublicRecord } from "./verdicts.js";
export type {
  LenzWebhooksOptions,
  CertificateTimestamped,
  CertificateWithdrawn,
  CheckCancelled,
  CheckCompleted,
  CheckEvent,
  CheckEventBase,
  CheckFailed,
  CitecheckCancelled,
  CitecheckCompleted,
  CitecheckEvent,
  CitecheckEventBase,
  CitecheckFailed,
  ReviewCancelled,
  ReviewCompleted,
  ReviewEvent,
  ReviewEventBase,
  ReviewFailed,
  VerificationCancelled,
  VerificationCompleted,
  VerificationFailed,
  VerificationNeedsInput,
  WebhookEvent,
  WebhookEventBase,
  WebhookEventKind,
  WebhookEventMap,
} from "./webhooks.js";

export type {
  AccuracyVerdict,
  CancelResult,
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
  CitationFindingDetail,
  MathFindingDetail,
  VisualFindingDetail,
  CitationRegistry,
  CitationSourcePage,
  CitationVerdict,
  ConfidenceBand,
  Confidence,
  Depth,
  FactFindingDetail,
  Failure,
  Finding,
  FindingStatus,
  FindingTriage,
  FindingVerdict,
  ReviewFinding,
  ReviewMetadataDifference,
  ReviewRegistered,
  RunProgress,
  RunResult,
  RunWarning,
  Stats,
  SuggestedEditItem,
  Suggestion,
  TriageCounts,
  VerifierKind,
  Verdict,
  Escalation,
  EscalationDisposition,
  EscalationPolicy,
  CitationPair,
  CitecheckPairInput,
  Citecheck,
  CitecheckAndWaitOptions,
  CitecheckInput,
  CitecheckOptions,
  CitecheckPolicy,
  CitecheckStarted,
  CitecheckStatus,
  CitecheckSummary,
  GetReviewOptions,
  GetStatusOptions,
  ListCertificatesInput,
  ListCertificatesOptions,
  ListChecksInput,
  ListChecksOptions,
  ListReviewsOptions,
  ReviewAndWaitOptions,
  ReviewAssessment,
  ReviewAssessmentCounts,
  ReviewCitation,
  ReviewCitationCheck,
  ReviewCitationCheckCounts,
  ReviewCitationDifference,
  ReviewCitationFailure,
  ReviewCitationFinding,
  ReviewCitationIssue,
  ReviewCitationRecord,
  ReviewCitationResult,
  ReviewCitationSource,
  ReviewCitationUncheckedReason,
  ExportReviewOptions,
  ReviewMoreCitation,
  ReviewClaim,
  ReviewCredits,
  ReviewEnvelope,
  ReviewEscalateOption,
  ReviewExport,
  ReviewExportFormat,
  ReviewFailure,
  ReviewFailureBlock,
  ReviewFileAndWaitOptions,
  ReviewFileOptions,
  ReviewFull,
  ReviewInput,
  ReviewOptions,
  ReviewIssue,
  ReviewIssues,
  ReviewList,
  ReviewListItem,
  ReviewOutcome,
  ReviewResult,
  ReviewStarted,
  ReviewStatus,
  ReviewSummary,
  ReviewVerification,
  ReviewVerificationCounts,
  VerdictLabel,
  VerificationVerdict,
  AssessClaim,
  SearchedPage,
  AssessInput,
  AssessResponse,
  RawBody,
  ResponseMeta,
  Result,
  ResultMeta,
  Assessment,
  Audit,
  BatchAccepted,
  BatchItemResult,
  CandidateClaim,
  ClaimLocation,
  MoreClaimLocation,
  UncheckedItem,
  Position,
  SuggestedEdit,
  SuggestedEdits,
  Certificate,
  CertificateListPage,
  CertificateStatus,
  CertificateSummary,
  Coverage,
  CoverageReason,
  CoverageStatus,
  WarrantyCertificate,
  DebateSide,
  ExtractFileOptions,
  ExtractInput,
  ExtractResponse,
  ExtractResult,
  ExtractStatus,
  ExtractedClaim,
  ExtractedClaims,
  ExtractedStatement,
  FailureClass,
  OnProgress,
  Progress,
  SelectInput,
  Source,
  Evidence,
  SuppliedSource,
  TaskAccepted,
  TaskStatus,
  TraceSource,
  Usage,
  UsageCapacity,
  UsageCredits,
  UsageExtract,
  Verification,
  VerificationList,
  VerificationListItem,
  VerificationTrace,
  VerifyAndWaitInput,
  VerifyBatchAndWaitInput,
  VerifyBatchInput,
  VerifyBatchOptions,
  VerifyBatchItem,
  BatchClaimItem,
  VerifyInput,
  VerifyOptions,
  WaitOptions,
  RequestOptions,
  VerifyAndWaitOptions,
} from "./types.js";

// VERSION is generated at build time from package.json#version by
// scripts/sync-version.mjs (runs as `prebuild`). _version.ts is
// gitignored; the release workflow updates package.json from the git
// tag before `npm run build` fires, so the bundled VERSION matches the
// published npm package exactly.
export { VERSION } from "./_version.js";
