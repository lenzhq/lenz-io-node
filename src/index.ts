/**
 * Official Node SDK for the Lenz Accuracy Verification API.
 *
 *     npm install lenz-io
 *
 * Check the facts, figures, and citations in your work. Five API calls:
 * `extract`, `assess` and `verify` form a research-depth ladder (find
 * claims, judge them fast, prove them deep); `review` runs it on a
 * whole draft and `citecheck` checks a draft's citations on their own.
 *
 * ```ts
 * import { Lenz, type AssessClaim } from 'lenz-io';
 * const client = new Lenz(); // reads LENZ_API_KEY
 *
 * // 1. extract — pull verifiable claims out of text (free, 1000 calls a day)
 * const out = await client.extract({ text: llmOutput });
 * const claims = (out.claims ?? []).map((c) => c.claim);
 *
 * // 2. assess — a quick verdict per claim: up to 20 claims a call, one row per
 * //    claim in the same order. A row with status 'failed' has no verdict
 * //    (`failure` says why); a compound item lists the rest in more_claims.
 * const quick: AssessClaim[] = [];
 * for (let i = 0; i < claims.length; i += 20) {
 *   quick.push(...(await client.assess({ claims: claims.slice(i, i + 20) })).claims);
 * }
 *
 * // 3. verify — deep-check the low-confidence rows (~90s, paid, 20 a call)
 * const doubtful = quick
 *   .filter((c) => c.status !== 'failed' && c.confidence === 'low' && c.claim)
 *   .map((c) => ({ claim: c.claim! }))
 *   .slice(0, 20);
 * const results = doubtful.length ? await client.verifyBatchAndWait({ claims: doubtful }) : [];
 * ```
 *
 * See https://lenz.io/api/v1/docs/ for the full API reference.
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
export { hasScore, isNoPublicRecord } from "./verdicts.js";
export type {
  LenzWebhooksOptions,
  CertificateTimestamped,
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
  CheckOptions,
  CheckResult,
  CheckStatus,
  CheckWebhookPayload,
  CitationCited,
  CitationFindingDetail,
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
  FindingVerdict,
  ReviewFinding,
  ReviewMetadataDifference,
  ReviewRegistered,
  SuggestedEditItem,
  Suggestion,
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
  Coverage,
  CoverageReason,
  CoverageStatus,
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
