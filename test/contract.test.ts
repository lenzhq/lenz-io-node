/**
 * Strict-deserialization contract test.
 *
 * The SDK's TypeScript types are erased at runtime, so we maintain a
 * parallel runtime keyset per interface and walk each captured server
 * response against it. Any key the server emits that isn't in the SDK
 * keyset fails CI with a precise location — catches rename misses that
 * the permissive `?` field types would silently absorb.
 *
 * Fixtures are frozen JSON in `test/fixtures/contract/` — the SAME
 * files the Python SDK validates against. Cross-language parity is the
 * point. When you rename a field in the SDK, you also rename it in the
 * keysets here; when the server adds a field, you add it to both
 * SDKs' keysets.
 */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  LenzAPIError,
  LenzGoneError,
  LenzQuotaExceededError,
  LenzRateLimitError,
  LenzUpstreamUnavailableError,
  mapResponseToError,
} from "../src/index.js";
import type {
  AssessClaim,
  AssessResponse,
  Position,
  ExtractedClaims,
  ReviewFull,
  ReviewIssues,
  Verification,
  VerificationListItem,
} from "../src/types.js";
import { LenzWebhooks } from "../src/webhooks.js";
import type { VerificationCompleted, VerificationFailed } from "../src/webhooks.js";
import { createHmac } from "node:crypto";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "fixtures", "contract");

function loadFixture(name: string): Record<string, unknown> {
  const raw = readFileSync(join(FIXTURES, name), "utf-8");
  return JSON.parse(raw) as Record<string, unknown>;
}

// Runtime keysets — parallel to `src/types.ts`. Keep in sync.
// Each entry is the set of top-level keys defined on that interface.
const KEYSETS: Record<string, ReadonlySet<string>> = {
  CancelResult: new Set(["task_id", "cancelled", "status"]),
  ExtractedClaims: new Set([
    "status",
    "statements",
    "claims",
    "claim",
    "identified_claims",
    "candidate_claims",
    "presumed_intent",
    "original_input",
    "language",
    "locations",
  ]),
  ExtractedStatement: new Set(["statement", "positions"]),
  ClaimLocation: new Set(["claim", "positions", "index"]),
  Position: new Set(["start", "end", "text"]),
  SearchedPage: new Set(["title", "url"]),
  AssessResponse: new Set([
    "status",
    "claims",
    "failure",
    "error",
    "error_code",
    "candidate_claims",
    "more_claims",
  ]),
  AssessClaim: new Set([
    "claim",
    "status",
    "failure",
    "more_claims",
    "verdict",
    "confidence",
    "verification_url",
    "rationale",
    "dissent",
    "searched_pages",
    "language",
    "error_code",
    "candidate_claims",
    "identified_claims",
    "hint",
    "suggested_rewrite",
  ]),
  TaskStatus: new Set([
    "status",
    "task_id",
    "reason",
    "progress",
    "result",
    "claims",
    "failure",
    "candidates",
    "error",
    "failure_reason",
    "failure_detail",
    "failure_class",
    "retryable",
    "docs_url",
    "hint",
  ]),
  Progress: new Set(["step", "index", "total", "elapsed_seconds", "poll_after_seconds"]),
  CandidateClaim: new Set(["claim", "text"]),
  Verification: new Set([
    "verification_id",
    "claim",
    "presumed_intent",
    "verdict",
    "confidence",
    "lenz_score",
    "key_finding",
    "executive_summary",
    "warnings",
    "sources",
    "audit",
    "created_at",
    "completed_at",
    "modified_at",
    "url",
    "language",
    "visibility",
    "depth",
    "coverage",
    "suggested_rewrite",
  ]),
  Coverage: new Set([
    "status",
    "reasons",
    "certificate_id",
    "certificate_url",
    "as_of",
    "currency",
    "cap",
    "aggregate",
    "terms_version",
  ]),
  Certificate: new Set([
    "document_version",
    "certificate_id",
    "record_version",
    "payload",
    "leaf",
    "signature",
    "key_id",
    "anchors",
    "withdrawn_at",
    "keys_url",
    "verifier_url",
  ]),
  VerificationListItem: new Set([
    "verification_id",
    "claim",
    "verdict",
    "confidence",
    "lenz_score",
    "key_finding",
    "executive_summary",
    "created_at",
    "completed_at",
    "modified_at",
    "url",
    "language",
    "suggested_rewrite",
  ]),
  Source: new Set(["source_name", "title", "url", "snippet", "snippet_language", "date", "origin"]),
  Audit: new Set([
    "adjudication_summary",
    "assessments",
    "debate_pro",
    "debate_con",
    "panel_agreement",
  ]),
  Assessment: new Set(["panelist_name", "focus_area", "score", "reasoning", "warnings"]),
  DebateSide: new Set(["role", "argument", "rebuttal"]),
  Usage: new Set([
    "plan",
    "plan_label",
    "quota_resets_at",
    "credits",
    "costs",
    "cost_options",
    "verify",
    "ask",
    "assess",
    "extract",
    "has_webhook_secret",
  ]),
  // `bonus` is the deprecated old name of `extra`, kept for existing callers.
  UsageCredits: new Set(["total", "used", "remaining", "extra", "bonus", "resets_at"]),
  // The block's `credits` is the deprecated alias of `bonus`, kept for
  // existing callers.
  UsageCapacity: new Set([
    "quota_used",
    "quota_total",
    "quota_remaining",
    "bonus",
    "credits",
    "remaining",
  ]),
  UsageExtract: new Set(["calls_today", "daily_limit", "unlimited"]),
  ReviewStarted: new Set(["review_id", "status"]),
  ReviewFull: new Set([
    "review_id",
    "view",
    "status",
    "outcome",
    "created_at",
    "completed_at",
    "language",
    "policy",
    "summary",
    "progress",
    "stats",
    "warnings",
    "credits",
    "poll_after_seconds",
    "findings",
    "issues",
    "failures",
    "citation_issues",
    "citation_failures",
    "unchecked",
    "more_claims",
    "more_claim_locations",
    "more_citations",
    "continuation",
    "pending_verifiers",
    "failure",
    "claims",
    "citations",
  ]),
  // The envelope without `claims`.
  ReviewIssues: new Set([
    "review_id",
    "view",
    "status",
    "outcome",
    "created_at",
    "completed_at",
    "language",
    "policy",
    "summary",
    "progress",
    "stats",
    "warnings",
    "credits",
    "poll_after_seconds",
    "findings",
    "issues",
    "failures",
    "citation_issues",
    "citation_failures",
    "unchecked",
    "more_claims",
    "more_claim_locations",
    "more_citations",
    "continuation",
    "pending_verifiers",
    "failure",
  ]),
  ReviewContinuation: new Set(["run_id", "status", "progress", "credits", "failure"]),
  ReviewContinuationProgress: new Set(["total", "completed", "failed", "remaining"]),
  ReviewContinueAccepted: new Set(["review_id", "continuation", "poll_after_seconds"]),
  ReviewContinuationWebhookPayload: new Set([
    "event",
    "event_id",
    "review_id",
    "run_id",
    "status",
    "continuation",
    "review",
    "attempt",
    "delivered_at",
  ]),
  RunProgress: new Set(["message", "completed", "total"]),
  Stats: new Set(["checked", "issues", "failed", "unchecked", "sources", "domains"]),
  RunWarning: new Set(["code", "verifier", "message"]),
  ReviewListItem: new Set([
    "review_id",
    "status",
    "outcome",
    "created_at",
    "completed_at",
    "language",
    "policy",
    "summary",
    "stats",
    "credits",
    "failure",
  ]),
  UncheckedItem: new Set(["item_id", "verifier", "index", "statement", "citation", "positions"]),
  EscalationPolicy: new Set([
    "verdicts",
    "confidence",
    "max_verifications",
    "max_assessments",
    "max_checks",
    "depth",
    "max_citations",
    "suggest_edits",
  ]),
  ReviewSummary: new Set([
    "claims_selected",
    "claims_found",
    "claim_limit",
    "claim_limit_exceeded",
    "claim_limit_reached",
    "input_truncated",
    "assessments",
    "verifications",
    "issues",
    "citations_found",
    "citations_selected",
    "citation_limit",
    "citation_limit_exceeded",
    "citation_limit_reached",
    "citation_checks",
    "citation_issues",
    "citations_skipped",
  ]),
  ReviewCitationCheckCounts: new Set(["checked", "unchecked", "failed"]),
  ReviewCitation: new Set([
    "index",
    "reference",
    "cited_url",
    "doi",
    "statement",
    "quotes",
    "position",
    "result",
    "check",
  ]),
  ReviewCitationResult: new Set(["finding", "source", "is_issue"]),
  ReviewCitationCheck: new Set([
    "status",
    "page_read",
    "page_title",
    "page_published_date",
    "page_language",
    "source_url",
    "source_version",
    "support",
    "snippet",
    "rationale",
    "quote",
    "missing_quote",
    "doi_registered",
    "metadata",
    "metadata_differences",
    "registered",
    "unchecked_reason",
    "hint",
    "failure",
  ]),
  ReviewCitationRecord: new Set(["title", "authors", "year", "journal"]),
  ReviewCitationDifference: new Set(["field", "cited", "registered"]),
  ReviewCitationIssue: new Set([
    "citation_index",
    "reference",
    "cited_url",
    "doi",
    "statement",
    "quotes",
    "position",
    "finding",
    "source",
    "snippet",
    "rationale",
    "missing_quote",
    "metadata_differences",
    "page_title",
    "failure",
  ]),
  ReviewCitationFailure: new Set(["citation_index", "reference", "cited_url", "doi", "failure"]),
  ReviewMoreCitation: new Set(["index", "reference", "cited_url", "doi", "sentence", "position"]),
  CitecheckStarted: new Set(["citecheck_id", "status"]),
  Citecheck: new Set([
    "citecheck_id",
    "status",
    "outcome",
    "created_at",
    "completed_at",
    "language",
    "poll_after_seconds",
    "policy",
    "summary",
    "credits",
    "citations",
    "citation_issues",
    "citation_failures",
    "more_citations",
    "failure",
  ]),
  CitecheckPolicy: new Set(["max_citations"]),
  CitecheckSummary: new Set([
    "citations_found",
    "citations_selected",
    "citation_limit",
    "citation_limit_exceeded",
    "citation_limit_reached",
    "citation_checks",
    "citation_issues",
  ]),
  ReviewAssessmentCounts: new Set(["completed", "failed"]),
  ReviewVerificationCounts: new Set(["planned", "completed", "failed"]),
  ReviewCredits: new Set(["charged"]),
  ReviewFailureBlock: new Set([
    "code",
    "detail",
    "failure_reason",
    "failure_class",
    "retryable",
    "hint",
    "docs_url",
  ]),
  Escalation: new Set(["matched_rules", "disposition"]),
  ReviewIssue: new Set([
    "claim_index",
    "claim",
    "verified_claim",
    "verdict",
    "confidence",
    "source",
    "verification_id",
    "verification_status",
    "verification_url",
    "url",
    "escalation",
    "key_finding",
    "rationale",
    "suggested_rewrite",
    "failure",
    "suggested_edits",
  ]),
  ReviewFailure: new Set(["claim_index", "claim", "stage", "failure"]),
  ReviewClaim: new Set([
    "index",
    "claim",
    "positions",
    "result",
    "assessment",
    "escalation",
    "verification",
    "suggested_edits",
  ]),
  SuggestedEdits: new Set(["status", "edits"]),
  SuggestedEdit: new Set(["position", "start", "end", "text", "replacement"]),
  ReviewResult: new Set(["verdict", "confidence", "source", "is_issue"]),
  ReviewAssessment: new Set([
    "status",
    "verdict",
    "confidence",
    "rationale",
    "dissent",
    "searched_pages",
    "verification_url",
    "error_code",
    "more_claims",
    "identified_claims",
    "hint",
    "suggested_rewrite",
    "failure",
  ]),
  ReviewVerification: new Set([
    "status",
    "content_status",
    "verification_id",
    "task_id",
    "claim",
    "language",
    "visibility",
    "depth",
    "verdict",
    "confidence",
    "lenz_score",
    "key_finding",
    "executive_summary",
    "suggested_rewrite",
    "warnings",
    "created_at",
    "completed_at",
    "modified_at",
    "verification_url",
    "url",
    "failure",
  ]),
  // The raw `review.*` webhook body (the parsed event renames these to camelCase).
  ReviewWebhookPayload: new Set([
    "event",
    "event_id",
    "review_id",
    "task_id",
    "status",
    "review",
    "attempt",
    "delivered_at",
  ]),
  Finding: new Set([
    "item_id",
    "index",
    "review_index",
    "verifier",
    "status",
    "is_issue",
    "statement",
    "positions",
    "verdict",
    "confidence",
    "rationale",
    "suggestion",
    "fact",
    "citation",
    "failure",
  ]),
  Suggestion: new Set(["rewrite", "edits"]),
  SuggestedEditItem: new Set(["start", "end", "text", "replacement"]),
  FactFindingDetail: new Set(["url", "sources", "sources_researched", "coverage"]),
  TraceSource: new Set(["title", "url", "source_name"]),
  CitationFindingDetail: new Set([
    "cited",
    "source",
    "reason",
    "snippet",
    "missing_quote",
    "registry",
    "hint",
  ]),
  CitationCited: new Set(["reference", "url", "doi", "quotes"]),
  CitationSourcePage: new Set(["url", "title", "published_date", "language", "version", "read"]),
  CitationRegistry: new Set(["registered", "differences"]),
  CheckResult: new Set([
    "check_id",
    "verifier",
    "status",
    "outcome",
    "created_at",
    "completed_at",
    "language",
    "poll_after_seconds",
    "progress",
    "stats",
    "warnings",
    "credits",
    "findings",
    "failure",
  ]),
  CheckWebhookPayload: new Set([
    "event",
    "event_id",
    "check_id",
    "status",
    "check",
    "attempt",
    "delivered_at",
  ]),
};

// For each parent interface + field name, which child interface (if any)
// should be walked? Maps to the nested-type relationships you'd see in
// `src/types.ts`. `null` means "treat as opaque" (e.g. dict bag fields).
const REVIEW_ENVELOPE_NESTED: Record<string, string | null> = {
  policy: "EscalationPolicy",
  summary: "ReviewSummary",
  progress: "RunProgress",
  stats: "Stats",
  warnings: "RunWarning",
  credits: "ReviewCredits",
  findings: "Finding",
  issues: "ReviewIssue",
  failures: "ReviewFailure",
  citation_issues: "ReviewCitationIssue",
  citation_failures: "ReviewCitationFailure",
  unchecked: "UncheckedItem",
  more_claim_locations: "ClaimLocation",
  more_citations: "ReviewMoreCitation",
  continuation: "ReviewContinuation",
  failure: "ReviewFailureBlock",
};

const NESTED: Record<string, Record<string, string | null>> = {
  ReviewFull: { ...REVIEW_ENVELOPE_NESTED, claims: "ReviewClaim", citations: "ReviewCitation" },
  ReviewIssues: REVIEW_ENVELOPE_NESTED,
  ReviewContinuation: {
    progress: "ReviewContinuationProgress",
    credits: "ReviewCredits",
    failure: "ReviewFailureBlock",
  },
  ReviewContinueAccepted: {
    continuation: "ReviewContinuation",
  },
  ReviewContinuationWebhookPayload: {
    continuation: "ReviewContinuation",
    review: "ReviewFull",
  },
  ReviewListItem: {
    policy: "EscalationPolicy",
    summary: "ReviewSummary",
    stats: "Stats",
    credits: "ReviewCredits",
    failure: "ReviewFailureBlock",
  },
  UncheckedItem: { positions: "Position" },
  ReviewSummary: {
    assessments: "ReviewAssessmentCounts",
    verifications: "ReviewVerificationCounts",
    citation_checks: "ReviewCitationCheckCounts",
  },
  ReviewCitation: {
    position: "Position",
    result: "ReviewCitationResult",
    check: "ReviewCitationCheck",
  },
  ReviewCitationCheck: {
    metadata_differences: "ReviewCitationDifference",
    registered: "ReviewCitationRecord",
    failure: "ReviewFailureBlock",
  },
  ReviewCitationIssue: {
    position: "Position",
    metadata_differences: "ReviewCitationDifference",
    failure: "ReviewFailureBlock",
  },
  ReviewCitationFailure: { failure: "ReviewFailureBlock" },
  ReviewMoreCitation: { position: "Position" },
  Citecheck: {
    policy: "CitecheckPolicy",
    summary: "CitecheckSummary",
    credits: "ReviewCredits",
    citations: "ReviewCitation",
    citation_issues: "ReviewCitationIssue",
    citation_failures: "ReviewCitationFailure",
    more_citations: "ReviewMoreCitation",
    failure: "ReviewFailureBlock",
  },
  CitecheckSummary: { citation_checks: "ReviewCitationCheckCounts" },
  ReviewIssue: {
    escalation: "Escalation",
    failure: "ReviewFailureBlock",
    suggested_edits: "SuggestedEdits",
  },
  ReviewFailure: { failure: "ReviewFailureBlock" },
  ReviewClaim: {
    positions: "Position",
    result: "ReviewResult",
    assessment: "ReviewAssessment",
    escalation: "Escalation",
    verification: "ReviewVerification",
    suggested_edits: "SuggestedEdits",
  },
  SuggestedEdits: { edits: "SuggestedEdit" },
  ReviewAssessment: { failure: "ReviewFailureBlock", searched_pages: "SearchedPage" },
  ReviewVerification: { failure: "ReviewFailureBlock" },
  ReviewWebhookPayload: { review: "ReviewFull" },
  Finding: {
    positions: "Position",
    suggestion: "Suggestion",
    fact: "FactFindingDetail",
    citation: "CitationFindingDetail",
    failure: "ReviewFailureBlock",
  },
  Suggestion: { edits: "SuggestedEditItem" },
  FactFindingDetail: {
    sources: "TraceSource",
    coverage: "Coverage",
  },
  CitationFindingDetail: {
    cited: "CitationCited",
    source: "CitationSourcePage",
    registry: "CitationRegistry",
  },
  CitationRegistry: {
    registered: "ReviewCitationRecord",
    differences: "ReviewCitationDifference",
  },
  CheckResult: {
    progress: "RunProgress",
    stats: "Stats",
    warnings: "RunWarning",
    credits: "ReviewCredits",
    findings: "Finding",
    failure: "ReviewFailureBlock",
  },
  CheckWebhookPayload: { check: "CheckResult" },
  ExtractedClaims: {
    statements: "ExtractedStatement",
    locations: "ClaimLocation",
    claims: "ClaimLocation",
  },
  ExtractedStatement: { positions: "Position" },
  ClaimLocation: { positions: "Position" },
  AssessResponse: { claims: "AssessClaim", failure: "ReviewFailureBlock" },
  AssessClaim: { failure: "ReviewFailureBlock", searched_pages: "SearchedPage" },
  TaskStatus: {
    result: "Verification",
    claims: "CandidateClaim",
    // Was `null` — an opaque dict bag. It has a shape now, so descend:
    // that is what makes this test catch a server-side progress change.
    progress: "Progress",
    failure: "ReviewFailureBlock",
  },
  Verification: {
    sources: "Source",
    audit: "Audit",
    coverage: "Coverage",
  },
  Certificate: {
    // Opaque on purpose. `payload` is the exact bytes the signature and both
    // anchors are taken over — descending into it would invite the SDK to
    // reconstruct it, and a reconstruction that differs by one byte produces
    // a different leaf and a document that no longer verifies. Hand it to the
    // verifier verbatim. `anchors` is opaque for the same reason.
    payload: null,
    anchors: null,
  },
  Audit: {
    assessments: "Assessment",
    debate_pro: "DebateSide",
    debate_con: "DebateSide",
  },
  Usage: {
    credits: "UsageCredits",
    costs: null, // capability → credits map; keys are the server's, verbatim
    // capability → parameter → value → credits. Opaque for the same reason
    // `costs` is: every level is keyed by the server's own names, and new
    // parameters appear without an SDK release.
    cost_options: null,
    verify: "UsageCapacity",
    ask: "UsageCapacity",
    assess: "UsageCapacity",
    extract: "UsageExtract",
  },
};

function walk(payload: unknown, ifaceName: string, path: string): string[] {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return [];
  }
  const keyset = KEYSETS[ifaceName];
  if (!keyset) {
    throw new Error(`No keyset for interface '${ifaceName}' — add it to KEYSETS`);
  }
  const errors: string[] = [];
  const obj = payload as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!keyset.has(key)) {
      errors.push(`${path || ifaceName}: unknown server field '${key}' (interface=${ifaceName})`);
    }
  }
  const nested = NESTED[ifaceName] ?? {};
  for (const [key, value] of Object.entries(obj)) {
    if (!keyset.has(key)) continue;
    const childIface = nested[key];
    if (childIface === undefined || childIface === null) continue;
    const childPath = path ? `${path}.${key}` : key;
    if (Array.isArray(value)) {
      value.forEach((item, i) => {
        errors.push(...walk(item, childIface, `${childPath}[${i}]`));
      });
    } else if (value && typeof value === "object") {
      errors.push(...walk(value, childIface, childPath));
    }
  }
  return errors;
}

describe("contract", () => {
  const cases: Array<[string, string]> = [
    ["extract_response.json", "ExtractedClaims"],
    // `no_match` (a focus that nothing matched) must deserialize into the
    // same model with the same key set — a new status, never a new shape.
    ["extract_response_no_match.json", "ExtractedClaims"],
    // `locate: true`: the claims traced back to the text, with where each is
    // made. The text opens with an emoji, so a UTF-16 slice would be off.
    ["extract_response_located.json", "ExtractedClaims"],
    ["assess_single_claim.json", "AssessResponse"],
    ["assess_multiclaim.json", "AssessResponse"],
    // The list form: one row per item sent, Error rows in position. The
    // response shape is the single form's — the four row fields are new.
    ["assess_claims_list.json", "AssessResponse"],
    // A long text: the checked rows, and the claims past them in
    // `more_claims`. Same fixture as the Python SDK.
    ["assess_more_claims.json", "AssessResponse"],
    // CONSTRUCTED: a "No Public Record" row (medium, never high), then failed
    // rows in the one failure vocabulary. Same fixture as the Python SDK.
    ["assess_no_public_record.json", "AssessResponse"],
    ["verify_status_completed.json", "TaskStatus"],
    ["verify_status_failed.json", "TaskStatus"],
    // CONSTRUCTED for the "No Public Record" outcome (same keys as the bodies
    // around it): a completed check with a null score and a confidence band,
    // a failed run whose `failure.code` is one of the collapsed set, and a
    // review that holds such a check (an issue with no rewrite: `issues_found`).
    ["verify_status_no_public_record.json", "TaskStatus"],
    ["verify_status_failed_collapsed_code.json", "TaskStatus"],
    ["review_completed_no_public_record.json", "ReviewFull"],
    // A quick check's "No Public Record" is an issue; a link the review could
    // not read fails it as `page_unreadable`. Same fixtures as the Python SDK.
    ["review_completed_quick_no_public_record.json", "ReviewFull"],
    ["review_failed_page_unreadable.json", "ReviewFull"],
    // The `processing` body. Under the server's `exclude_unset` a completed
    // body has no `progress` key at all and this one has no `result` — the
    // fixtures are the two halves of that contract.
    ["verify_status_processing.json", "TaskStatus"],
    ["verifications_detail.json", "Verification"],
    // Sources with `snippet_language`: null (English), two language codes, and a
    // source from an API that predates the key. Same fixture as Python.
    ["verifications_detail_snippet_language.json", "Verification"],
    // Both halves of the coverage contract: the server omits `coverage`
    // entirely when the feature is off (that is `verifications_detail`),
    // emits a full block with a certificate when a verdict qualifies, and a
    // full block with `reasons` and null certificate fields when it does not.
    ["verifications_detail_covered.json", "Verification"],
    ["verifications_detail_uncovered.json", "Verification"],
    ["certificate.json", "Certificate"],
    ["usage.json", "Usage"],
    // A real review, recorded state by state, plus the two failures that
    // end one before it assesses anything.
    ["review_accepted.json", "ReviewStarted"],
    ["review_queued.json", "ReviewFull"],
    ["review_assessing.json", "ReviewFull"],
    ["review_verifying.json", "ReviewFull"],
    ["review_completed.json", "ReviewFull"],
    ["review_completed_issues.json", "ReviewIssues"],
    ["review_incomplete.json", "ReviewFull"],
    ["review_failed_no_claim.json", "ReviewFull"],
    ["review_failed_insufficient_credits.json", "ReviewFull"],
    // The citation check, recorded: every row pending, some running, the
    // finished review in both views, and a quote finding.
    ["review_citations_pending.json", "ReviewFull"],
    ["review_citations_verifying.json", "ReviewFull"],
    ["review_citations_completed.json", "ReviewFull"],
    ["review_citations_completed_issues.json", "ReviewIssues"],
    ["review_citations_quote.json", "ReviewFull"],
    // CONSTRUCTED, not recorded: the row states a live run cannot be made to
    // produce on demand (our failure with and without a finding), and a
    // supported row. Same keys as the recorded bodies.
    ["review_citations_constructed.json", "ReviewFull"],
    // A review with the claims and citations found past its caps, recorded.
    ["review_citations_more.json", "ReviewFull"],
    // A review whose claim rows say where the draft makes each claim, recorded.
    ["review_completed_located.json", "ReviewFull"],
    // A review that asked for suggested edits: a claim row's and its issue's
    // `suggested_edits`. Same fixture as the Python SDK.
    ["review_completed_suggested_edits.json", "ReviewFull"],
    // /citecheck, recorded: the receipt, a check of a draft's first four
    // citations, and a check of two statement-source pairs.
    ["citecheck_accepted.json", "CitecheckStarted"],
    ["citecheck_completed.json", "Citecheck"],
    ["citecheck_pairs_completed.json", "Citecheck"],
    ["review_webhook_completed.json", "ReviewWebhookPayload"],
    ["review_webhook_failed.json", "ReviewWebhookPayload"],
  ];

  for (const [fixture, iface] of cases) {
    it(`${fixture} → ${iface} has no unknown fields`, () => {
      const payload = loadFixture(fixture);
      const errors = walk(payload, iface, "");
      if (errors.length > 0) {
        throw new Error(
          `${fixture} → ${iface}:\n${errors.join("\n")}\n\n` +
            `Either add these to src/types.ts + the KEYSETS in this file, ` +
            `or update the fixture if this is stale capture.`,
        );
      }
    });
  }

  it("a completed body keeps modified_at null and omits the other branches", () => {
    // The server serialises with `exclude_unset`, not `exclude_none`.
    // `exclude_none` applies recursively and would strip `modified_at`
    // whenever it is null — which is every same-day completion. If this key
    // disappears from the fixture, the server changed the wrong flag.
    const payload = loadFixture("verify_status_completed.json");
    const result = payload["result"] as Record<string, unknown>;
    expect("modified_at" in result).toBe(true);
    expect(result["modified_at"]).toBeNull();
    for (const absent of ["progress", "claims", "candidates", "error"]) {
      expect(absent in payload).toBe(false);
    }
  });

  it("walks CheckResult -> Finding -> FactFindingDetail -> Coverage cleanly and rejects unknown nested keys", () => {
    const checkCovered = {
      check_id: "chk_cov",
      verifier: "fact",
      status: "completed",
      outcome: "clean",
      created_at: "2026-12-05T10:00:00Z",
      completed_at: "2026-12-05T10:00:20Z",
      language: "en",
      poll_after_seconds: null,
      credits: { charged: 1 },
      findings: [
        {
          index: 0,
          review_index: 0,
          verifier: "fact",
          status: "completed",
          is_issue: false,
          statement: "The EU AI Act entered into force on 1 August 2024.",
          positions: [
            { start: 0, end: 49, text: "The EU AI Act entered into force on 1 August 2024." },
          ],
          verdict: "Accurate",
          confidence: "high",
          rationale: "Regulation (EU) 2024/1689 entered into force on 1 August 2024.",
          suggestion: null,
          fact: {
            url: "https://lenz.io/workbench/ver_123",
            sources: [
              { title: "EUR-Lex", url: "https://eur-lex.europa.eu/", source_name: "EUR-Lex" },
            ],
            sources_researched: 24,
            coverage: loadFixture("verifications_detail_covered.json")["coverage"],
          },
          citation: null,
          failure: null,
        },
      ],
      failure: null,
    };
    expect(walk(checkCovered, "CheckResult", "")).toEqual([]);

    const withNullSourcesResearched = structuredClone(checkCovered);
    (withNullSourcesResearched.findings[0]!.fact as Record<string, unknown>)["sources_researched"] =
      null;
    expect(walk(withNullSourcesResearched, "CheckResult", "")).toEqual([]);

    const withoutSourcesResearched = structuredClone(checkCovered);
    delete (withoutSourcesResearched.findings[0]!.fact as Record<string, unknown>)[
      "sources_researched"
    ];
    expect(walk(withoutSourcesResearched, "CheckResult", "")).toEqual([]);

    const withoutReviewIndex = structuredClone(checkCovered);
    delete (withoutReviewIndex.findings[0] as Record<string, unknown>)["review_index"];
    expect(walk(withoutReviewIndex, "CheckResult", "")).toEqual([]);

    const withRogueCoverageKey = structuredClone(checkCovered);
    (withRogueCoverageKey.findings[0]!.fact.coverage as Record<string, unknown>)["rogue_key"] = 1;
    expect(walk(withRogueCoverageKey, "CheckResult", "")[0]).toContain("rogue_key");
  });

  it("progress carries the five typed fields, not the pipeline's internals", () => {
    const payload = loadFixture("verify_status_processing.json");
    const progress = payload["progress"] as Record<string, unknown>;
    expect(Object.keys(progress).sort()).toEqual([
      "elapsed_seconds",
      "index",
      "poll_after_seconds",
      "step",
      "total",
    ]);
    expect(progress["step"]).toBe("research");
    expect(progress["index"]).toBe(2);
    expect(progress["total"]).toBe(5);
    expect("result" in payload).toBe(false);
  });

  it("webhook payload result block matches Verification", () => {
    // The webhook `result` is typed as Record<string, unknown> on the
    // dataclass side, but its server contents match `Verification`
    // exactly. Walk it to catch verdict-block shape drift.
    const payload = loadFixture("webhook_payload_completed.json");
    const result = (payload["result"] as Record<string, unknown>) ?? {};
    const errors = walk(result, "Verification", "result");
    if (errors.length > 0) {
      throw new Error(
        `webhook_payload_completed.json → Verification (via .result):\n${errors.join("\n")}`,
      );
    }
  });

  it("extract locations slice the text by code point, one entry per claim in order", () => {
    const out = loadFixture("extract_response_located.json") as ExtractedClaims;
    const text = out.original_input!;
    const locations = out.locations!;
    expect(locations.map((l) => l.claim)).toEqual(out.identified_claims);
    for (const location of locations) {
      // On /extract every returned claim is placed.
      expect(location.positions).not.toBeNull();
      expect(location.positions!.length).toBeGreaterThanOrEqual(1);
      expect(location.positions!.length).toBeLessThanOrEqual(10);
      for (const p of location.positions!) {
        expect(p.start).not.toBeNull();
        expect(p.end).not.toBeNull();
        // In bounds first: slice silently clamps an end past the text.
        expect(p.start!).toBeGreaterThanOrEqual(0);
        expect(p.end!).toBeGreaterThan(p.start!);
        expect(p.end!).toBeLessThanOrEqual(Array.from(text).length);
        expect(Array.from(text).slice(p.start!, p.end!).join("")).toBe(p.text);
      }
    }
    // The offsets are code points: a UTF-16 slice lands one unit early after
    // the leading emoji.
    const first = locations[0]!.positions![0]!;
    expect(text.slice(first.start!, first.end!)).not.toBe(first.text);

    // The language the claims are written in rides along, in English here.
    expect(out.language).toBe("en");

    // The other extract fixtures predate `locations`; they read as null.
    const plain = loadFixture("extract_response.json") as ExtractedClaims;
    expect(plain.locations ?? null).toBeNull();
  });

  it("suggested_rewrite: a rewrite on a False verdict, null on a True one, absent on an older one", () => {
    // Three states, one reading: a caller writes `v.suggested_rewrite ?? null`.
    const completed = loadFixture("verify_status_completed.json")["result"] as Verification;
    expect(completed.verdict).toBe("False");
    expect(typeof completed.suggested_rewrite).toBe("string");
    expect(completed.suggested_rewrite).toMatch(/photoelectric effect/);

    const detail = loadFixture("verifications_detail.json") as Verification;
    expect(detail.verdict).toBe("True");
    expect(detail.suggested_rewrite).toBeNull();

    // A response from an API that predates the field carries no key.
    const older: Partial<Verification> = { ...detail };
    delete older.suggested_rewrite;
    expect(older).not.toHaveProperty("suggested_rewrite");
    expect(older.suggested_rewrite ?? null).toBeNull();
  });

  it("snippet_language: a code when the quote is not English, null for English, absent on an older API", () => {
    const detail = loadFixture("verifications_detail_snippet_language.json") as Verification;
    expect(detail.sources?.map((s) => s.snippet_language)).toEqual([null, "uk", "pt", undefined]);
    // The last source has no key at all; the first has an explicit null.
    expect(detail.sources?.[0]).toHaveProperty("snippet_language", null);
    expect(detail.sources?.[3]).not.toHaveProperty("snippet_language");
    // A response from before the field reads as "no language".
    const older = loadFixture("verifications_detail.json") as Verification;
    expect(older.sources?.[0]?.snippet_language ?? null).toBeNull();
  });

  it("list items carry suggested_rewrite: a string on a False row, null on a True one", () => {
    // The same bytes as the Python SDK's copy; `verifications.list` and
    // `library.list` return this page shape.
    const page = loadFixture("verifications_list.json");
    const items = page["items"] as Record<string, unknown>[];
    for (const [i, item] of items.entries()) {
      const errors = walk(item, "VerificationListItem", `items[${i}]`);
      if (errors.length > 0) {
        throw new Error(`verifications_list.json → VerificationListItem:\n${errors.join("\n")}`);
      }
    }
    const byVerdict = Object.fromEntries(
      items.map((it) => [it["verdict"], it["suggested_rewrite"]]),
    );
    expect(typeof byVerdict["False"]).toBe("string");
    expect(byVerdict["True"]).toBeNull();
  });

  it("url: finished verifications and list items expose the claim page address, and older rows omit it", () => {
    const detail = loadFixture("verifications_detail.json") as Verification;
    expect(detail.url).toBe("https://lenz.io/c/water-boils-at-100c-at-sea-level-a1b2c3d4");

    const status = loadFixture("verify_status_completed.json")["result"] as Verification;
    expect(status.url).toBe(
      "https://lenz.io/c/albert-einstein-won-the-1921-nobel-prize-in-physics-a1b2c3d4",
    );

    const nprStatus = loadFixture("verify_status_no_public_record.json")["result"] as Verification;
    expect(nprStatus.url).toBe("https://lenz.io/c/acme-corps-founder-gave-a-keynote-a1b2c3d4");

    const page = loadFixture("verifications_list.json");
    const items = page["items"] as Record<string, unknown>[];
    expect(items[0]?.["url"]).toBe(
      "https://lenz.io/c/albert-einstein-won-the-1921-nobel-prize-in-physics-a1b2c3d4",
    );
    expect(items[1]?.["url"]).toBe("https://lenz.io/c/water-boils-at-100c-at-sea-level-e5f6a7b8");

    const webhookPayload = loadFixture("webhook_payload_completed.json");
    webhookPayload["delivered_at"] = new Date().toISOString();
    const secret = "whsec_test";
    const body = JSON.stringify(webhookPayload);
    const signature = "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
    const webhook = new LenzWebhooks({ secret }).parse(body, {
      "X-Lenz-Signature": signature,
    }) as VerificationCompleted;
    expect(webhook.event).toBe("verification.completed");
    expect(webhook.result["url"]).toBe("https://lenz.io/c/sample-claim-text-a1b2c3d4");

    // Explicit null url and omitted url both pass contract validation
    const detailNull = { ...loadFixture("verifications_detail.json"), url: null };
    expect(walk(detailNull, "Verification", "")).toEqual([]);
    expect((detailNull as Verification).url).toBeNull();

    const detailWithoutUrl = { ...loadFixture("verifications_detail.json") };
    delete detailWithoutUrl["url"];
    expect(walk(detailWithoutUrl, "Verification", "")).toEqual([]);

    const itemNull = { ...(items[0] as Record<string, unknown>), url: null };
    expect(walk(itemNull, "VerificationListItem", "")).toEqual([]);
    expect((itemNull as VerificationListItem).url).toBeNull();

    const itemWithoutUrl = { ...(items[0] as Record<string, unknown>) };
    delete itemWithoutUrl["url"];
    expect(walk(itemWithoutUrl, "VerificationListItem", "")).toEqual([]);
  });

  it("assess lists the claims past the ones checked in more_claims", () => {
    const payload = loadFixture("assess_more_claims.json") as unknown as AssessResponse;
    expect(payload.claims).toHaveLength(2);
    expect(payload.more_claims).toEqual([
      "Kaleva Energy's Kuopio plant opened in 1967.",
      "Kaleva Energy's Lahti plant employed 249 people at the end of 2025.",
    ]);
    // A response without the key (an older server) reads as none.
    const old = loadFixture("assess_single_claim.json") as unknown as AssessResponse;
    expect(old.more_claims ?? []).toEqual([]);
  });

  it("assess rows carry searched_pages, and rows from before it read as none", () => {
    const rows = loadFixture("assess_claims_list.json")["claims"] as AssessClaim[];
    expect(rows[0]!.searched_pages).toEqual([
      { title: "Boiling point", url: "https://en.wikipedia.org/wiki/Boiling_point" },
      {
        title: "Phase transitions",
        url: "https://openstax.org/books/chemistry-2e/pages/10-3-phase-transitions",
      },
    ]);
    expect(rows[1]!.searched_pages).toHaveLength(1);
    // A failed row carries an empty list.
    for (const row of rows.slice(2)) expect(row.searched_pages).toEqual([]);
    // A response stored before the API added the key reads as none.
    const old = loadFixture("assess_single_claim.json") as unknown as AssessResponse;
    for (const row of old.claims) expect(row.searched_pages ?? []).toEqual([]);
  });

  it("assess rows carry the reviewers' notes, and rows without them still fit", () => {
    const rows = loadFixture("assess_claims_list.json")["claims"] as AssessClaim[];
    // A verdict row carries a rationale; a dissent only sometimes.
    expect(rows[0]!.rationale).toBeTruthy();
    expect(rows[0]!.dissent).toBeNull();
    expect(rows[1]!.rationale).toBeTruthy();
    expect(rows[1]!.dissent).toBeTruthy();
    // An Error row carries neither.
    for (const row of rows.slice(2)) {
      expect(row.rationale).toBeNull();
      expect(row.dissent).toBeNull();
    }
    // A response stored before the API gained the two fields is replayed as it
    // was stored: neither key is present, and both read `undefined`.
    const old = loadFixture("assess_single_claim.json")["claims"] as AssessClaim[];
    expect(old.length).toBeGreaterThan(0);
    for (const row of old) {
      expect(row).not.toHaveProperty("rationale");
      expect(row.rationale ?? null).toBeNull();
      expect(row.dissent ?? null).toBeNull();
    }
  });

  it("assess claims list keeps one row per item, Error rows in position", () => {
    const payload = loadFixture("assess_claims_list.json");
    expect(payload["error"]).toBeNull();
    const rows = payload["claims"] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r["verdict"])).toEqual(["True", "Mixed", "Error", "Error"]);

    // Every row carries all four fields, whatever its verdict.
    for (const row of rows) {
      for (const key of ["error_code", "candidate_claims", "identified_claims", "hint"]) {
        expect(row).toHaveProperty(key);
      }
    }
    // A plain verdict row: null / [] / [] / null.
    expect(rows[0]!["error_code"]).toBeNull();
    expect(rows[0]!["hint"]).toBeNull();
    // A compound item: verdict on the main claim, the rest on the row, with a hint.
    expect(rows[1]!["identified_claims"]).toHaveLength(1);
    expect(rows[1]!["hint"]).toBeTruthy();
    // Error rows: error_code + hint always; candidate_claims is still sent,
    // always empty since 2026-09-12.
    expect(rows[2]!["error_code"]).toBe("no_claim");
    expect(rows[3]!["error_code"]).toBe("timeout");
    for (const row of rows) {
      expect(row["candidate_claims"]).toEqual([]);
    }
    for (const row of rows.slice(2)) {
      expect(row["confidence"]).toBe("low");
      expect(row["verification_url"]).toBeNull();
      expect(row["hint"]).toBeTruthy();
    }
  });

  it("assess multiclaim parses to typed entries", () => {
    const payload = loadFixture("assess_multiclaim.json");
    const claims = payload["claims"] as Array<Record<string, unknown>>;
    expect(claims).toHaveLength(3);
    expect(claims[0]!["verdict"]).toBe("True");
    expect(claims[0]!["confidence"]).toBe("high");
    expect(claims[0]!["verification_url"]).toBeTruthy();
  });

  // The error envelopes are part of the wire contract too, and drift between
  // the two SDKs' error mapping is exactly what this file exists to catch.
  // Both SDKs validate the SAME fixture files.
  it("402 envelope maps every field onto LenzQuotaExceededError", () => {
    const fixture = loadFixture("error_quota_402.json");
    const err = mapResponseToError(402, JSON.stringify(fixture), {}) as LenzQuotaExceededError;

    expect(err).toBeInstanceOf(LenzQuotaExceededError);
    expect(err.message).toBe(fixture["detail"]);
    expect(err.code).toBe(fixture["code"]);
    expect(err.upgradeUrl).toBe(fixture["upgrade_url"]);
    expect(err.remaining).toBe(fixture["remaining"]);
    expect(err.resetsAt).toBe(fixture["resets_at"]);
    // Pool units, alongside the capability-unit `remaining`/`requested`.
    expect(err.creditBalance).toBe(fixture["credits_remaining"]);
    expect(err.cost).toBe(fixture["cost"]);

    // Every key the server sends must be consumed by a typed field or
    // deliberately skipped — an unhandled key means the mapper drifted.
    const handled = new Set([
      "detail",
      "code",
      "upgrade_url",
      "remaining",
      "resets_at",
      "requested",
      "credits_remaining",
      "cost",
    ]);
    // `doc_url` is intentionally not mapped: the SDK sets its own docUrl from
    // the status table so the link is right even on an older server.
    handled.add("doc_url");
    const unhandled = Object.keys(fixture).filter((k) => !handled.has(k));
    expect(unhandled).toEqual([]);
  });

  it("410 purged envelope maps every field onto LenzGoneError", () => {
    const fixture = loadFixture("error_purged_410.json");
    const err = mapResponseToError(410, JSON.stringify(fixture), {}) as LenzGoneError;

    expect(err).toBeInstanceOf(LenzGoneError);
    expect(err.message).toBe(fixture["detail"]);
    expect(err.code).toBe(fixture["code"]);
    expect(err.purgedAt).toBe(fixture["purged_at"]);

    const handled = new Set(["detail", "code", "purged_at"]);
    const unhandled = Object.keys(fixture).filter((k) => !handled.has(k));
    expect(unhandled).toEqual([]);
  });

  it("429 envelope maps every field onto LenzRateLimitError", () => {
    const fixture = loadFixture("error_rate_limit_429.json");
    const err = mapResponseToError(429, JSON.stringify(fixture), {}) as LenzRateLimitError;

    expect(err).toBeInstanceOf(LenzRateLimitError);
    expect(err.message).toBe(fixture["detail"]);
    expect(err.code).toBe(fixture["code"]);
    expect(err.limit).toBe(fixture["limit"]);
    expect(err.resetInSeconds).toBe(fixture["reset_in_seconds"]);
    expect(err.retryAfter).toBe(fixture["reset_in_seconds"]);
    // upgrade_url is on 429 too — the daily /extract cap is lifted by a plan.
    expect(err.upgradeUrl).toBe(fixture["upgrade_url"]);

    const handled = new Set([
      "detail",
      "code",
      "limit",
      "reset_in_seconds",
      "upgrade_url",
      "doc_url",
    ]);
    const unhandled = Object.keys(fixture).filter((k) => !handled.has(k));
    expect(unhandled).toEqual([]);
  });

  // The two 503 shapes (provider exhaustion on the sync endpoints; the
  // admission-control shed on /verify) map to LenzUpstreamUnavailableError —
  // a LenzAPIError subclass so existing handlers keep catching it.
  for (const [fixtureName, expectedCode, expectedRetryAfter] of [
    ["error_upstream_unavailable_503.json", "upstream_unavailable", 90],
    ["error_capacity_503.json", "capacity", 105],
  ] as Array<[string, string, number]>) {
    it(`503 envelope ${fixtureName} maps every field onto LenzUpstreamUnavailableError`, () => {
      const fixture = loadFixture(fixtureName);
      const err = mapResponseToError(
        503,
        JSON.stringify(fixture),
        {},
      ) as LenzUpstreamUnavailableError;

      expect(err).toBeInstanceOf(LenzUpstreamUnavailableError);
      expect(err).toBeInstanceOf(LenzAPIError);
      expect(err.message).toBe(fixture["detail"]);
      expect(err.code).toBe(expectedCode);
      expect(err.retryAfter).toBe(expectedRetryAfter);
      expect(err.body).toEqual(fixture);

      const handled = new Set(["detail", "code", "retry_after", "doc_url"]);
      const unhandled = Object.keys(fixture).filter((k) => !handled.has(k));
      expect(unhandled).toEqual([]);
    });
  }

  it("webhook failed payload maps every field onto VerificationFailed", () => {
    const payload = loadFixture("webhook_payload_failed.json");
    // Fresh delivered_at so the fixture (frozen in time) clears the replay
    // window; the key SET under test is unchanged.
    payload["delivered_at"] = new Date().toISOString();
    const secret = "whsec_test";
    const body = JSON.stringify(payload);
    const signature = "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
    const webhooks = new LenzWebhooks({ secret });
    const event = webhooks.parse(body, { "X-Lenz-Signature": signature }) as VerificationFailed;

    expect(event.event).toBe("verification.failed");
    expect(event.error).toBe(payload["error"]);
    expect(event.failureClass).toBe(payload["failure_class"]);
    expect(event.retryable).toBe(payload["retryable"]);
    expect(event.status).toBe("failed");

    // Every payload key is consumed by a typed camelCase attribute (or is one
    // of the always-present-but-null slots that belong to the other events).
    const handled = new Set([
      "event",
      "task_id",
      "attempt",
      "delivered_at",
      "verification_id",
      "batch_id",
      "status",
      "error",
      "failure_class",
      "retryable",
      "result",
      "needs_input",
    ]);
    const unhandled = Object.keys(payload).filter((k) => !handled.has(k));
    expect(unhandled).toEqual([]);
  });
});

describe("review fixtures", () => {
  // The walker only proves no key is UNKNOWN. These prove the fixtures are
  // not so thin that the walk proved nothing: every nested type is present.
  it("the recorded states cover every nested review shape", () => {
    const completed = loadFixture("review_completed.json");
    const errors = walk(completed, "ReviewFull", "");
    expect(errors).toEqual([]);
    const claims = completed["claims"] as Array<Record<string, unknown>>;
    expect(claims.some((c) => c["verification"] !== null)).toBe(true);
    const incomplete = loadFixture("review_incomplete.json");
    // The quick issue the cap left out sorts last, after the two deep ones.
    const incompleteIssues = incomplete["issues"] as Array<Record<string, unknown>>;
    expect(incompleteIssues.map((i) => i["claim_index"])).toEqual([0, 3, 2]);
    expect(incompleteIssues[2]!["source"]).toBe("assessment");
    // While assessing, escalation is not decided yet.
    const assessing = loadFixture("review_assessing.json");
    const assessingClaims = assessing["claims"] as Array<Record<string, unknown>>;
    expect(assessingClaims.map((c) => c["escalation"])).toEqual([null, null, null, null]);
    expect((incomplete["failures"] as unknown[]).length).toBeGreaterThan(0);
    expect(
      (incomplete["issues"] as Array<Record<string, unknown>>).some(
        (i) => (i["escalation"] as Record<string, unknown>)["disposition"] === "cap",
      ),
    ).toBe(true);
  });

  it("the issues view has no claims[], and both lists are arrays in every state", () => {
    expect("claims" in loadFixture("review_completed_issues.json")).toBe(false);
    for (const name of [
      "review_queued.json",
      "review_assessing.json",
      "review_verifying.json",
      "review_completed.json",
      "review_completed_issues.json",
      "review_incomplete.json",
      "review_failed_no_claim.json",
      "review_failed_insufficient_credits.json",
    ]) {
      const body = loadFixture(name);
      expect(Array.isArray(body["issues"]), name).toBe(true);
      expect(Array.isArray(body["failures"]), name).toBe(true);
    }
  });

  it("review positions: every row and every more_claims entry says where the draft makes it", () => {
    const body = loadFixture("review_completed_located.json") as unknown as ReviewFull;
    const checkPositions = (positions: Position[]) => {
      expect(positions.length).toBeGreaterThanOrEqual(1);
      expect(positions.length).toBeLessThanOrEqual(10);
      let previous = -1;
      for (const p of positions) {
        expect(typeof p.start).toBe("number");
        expect(typeof p.end).toBe("number");
        expect(p.start!).toBeGreaterThanOrEqual(0);
        expect(p.end!).toBeGreaterThan(p.start!);
        // Text order.
        expect(p.start!).toBeGreaterThanOrEqual(previous);
        previous = p.start!;
        // Code points, not UTF-16 units.
        expect(p.end! - p.start!).toBe(Array.from(p.text!).length);
      }
    };
    expect(body.claims.length).toBeGreaterThan(0);
    for (const claim of body.claims) {
      expect(Array.isArray(claim.positions)).toBe(true);
      checkPositions(claim.positions!);
    }
    const more = body.more_claims!;
    const moreLocations = body.more_claim_locations!;
    expect(Array.isArray(moreLocations)).toBe(true);
    // One `{claim, positions}` per more_claims entry, same order.
    expect(moreLocations.map((l) => l.claim)).toEqual(more);
    for (const location of moreLocations) {
      if (location.positions !== null) checkPositions(location.positions);
    }
  });

  it("citation positions share the claim position shape, with text null", () => {
    const names = [
      "review_citations_completed.json",
      "review_citations_more.json",
      "citecheck_completed.json",
    ];
    let seen = 0;
    for (const name of names) {
      const body = loadFixture(name) as Record<string, unknown>;
      const rows = [
        ...((body["citations"] as Array<Record<string, unknown>> | undefined) ?? []),
        ...((body["citation_issues"] as Array<Record<string, unknown>> | undefined) ?? []),
        ...((body["more_citations"] as Array<Record<string, unknown>> | null | undefined) ?? []),
      ];
      for (const row of rows) {
        const p = row["position"] as Position | null;
        if (p === null) continue;
        expect(Object.keys(p).sort(), name).toEqual(["end", "start", "text"]);
        expect(p.text, name).toBeNull();
        expect(typeof p.start, name).toBe("number");
        seen += 1;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it("review positions read as null when null, and when an older server omits them", () => {
    const located = loadFixture("review_completed_located.json") as unknown as ReviewFull;
    const nulled: ReviewFull = {
      ...located,
      more_claim_locations: null,
      claims: located.claims.map((c) => ({ ...c, positions: null })),
    };
    const roundTripped = JSON.parse(JSON.stringify(nulled)) as ReviewFull;
    expect(walk(roundTripped, "ReviewFull", "")).toEqual([]);
    for (const claim of roundTripped.claims) expect(claim.positions ?? null).toBeNull();
    expect(roundTripped.more_claim_locations ?? null).toBeNull();

    // The earlier recorded bodies predate both keys.
    const older = loadFixture("review_completed.json") as unknown as ReviewFull;
    expect("more_claim_locations" in older).toBe(false);
    expect(walk(older, "ReviewFull", "")).toEqual([]);
    for (const claim of older.claims) {
      expect("positions" in claim).toBe(false);
      expect(claim.positions ?? null).toBeNull();
    }
    expect(older.more_claim_locations ?? null).toBeNull();
    const olderIssues = loadFixture("review_completed_issues.json") as unknown as ReviewIssues;
    expect(olderIssues.more_claim_locations ?? null).toBeNull();
  });

  it("walks RunProgress, Stats, and RunWarning across ReviewFull, ReviewIssues, ReviewListItem, CheckResult, and webhooks", () => {
    const runningProgress = { message: "Checking statements", completed: 2, total: 5 };
    const stats = {
      checked: 5,
      issues: 1,
      failed: 0,
      unchecked: 2,
      sources: 11,
      domains: null,
    };
    const warnings = [
      { code: "input_truncated", verifier: null, message: "Draft truncated at 50,000 characters." },
      { code: "citations_skipped", verifier: "citation", message: "Citation check skipped." },
    ];

    const completedFixture = loadFixture("review_completed.json");
    const completedReview = {
      ...completedFixture,
      progress: null,
      stats,
      warnings,
    };
    const runningReview = {
      ...loadFixture("review_assessing.json"),
      progress: runningProgress,
      stats,
      warnings: [],
    };
    const issuesReview = {
      ...loadFixture("review_completed_issues.json"),
      progress: null,
      stats,
      warnings,
    };
    const listItem = {
      review_id: "rev_list_1",
      status: "completed",
      outcome: "issues_found",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:01:00Z",
      language: "en",
      policy: completedFixture["policy"],
      summary: completedFixture["summary"],
      stats,
      credits: completedFixture["credits"],
      failure: null,
    };
    const checkResult = {
      check_id: "chk_contract_1",
      verifier: "fact",
      status: "completed",
      outcome: "clean",
      created_at: "2026-10-11T10:00:00Z",
      completed_at: "2026-10-11T10:00:08Z",
      language: "en",
      poll_after_seconds: null,
      progress: null,
      stats,
      warnings,
      credits: { charged: 1 },
      findings: [],
      failure: null,
    };
    const reviewWebhook = {
      ...loadFixture("review_webhook_completed.json"),
      review: completedReview,
    };
    const checkWebhook = {
      event: "check.completed",
      event_id: "evt_chk_1",
      check_id: "chk_contract_1",
      status: "completed",
      check: checkResult,
      attempt: 1,
      delivered_at: "2026-10-11T10:00:09Z",
    };

    expect(walk(runningReview, "ReviewFull", "")).toEqual([]);
    expect(walk(completedReview, "ReviewFull", "")).toEqual([]);
    expect(walk(issuesReview, "ReviewIssues", "")).toEqual([]);
    expect(walk(listItem, "ReviewListItem", "")).toEqual([]);
    expect(walk(checkResult, "CheckResult", "")).toEqual([]);
    expect(walk(reviewWebhook, "ReviewWebhookPayload", "")).toEqual([]);
    expect(walk(checkWebhook, "CheckWebhookPayload", "")).toEqual([]);

    // Unknown nested fields inside progress, stats, or warnings must fail walk().
    expect(
      walk({ ...runningReview, progress: { ...runningProgress, extra_p: 1 } }, "ReviewFull", ""),
    ).toEqual(["progress: unknown server field 'extra_p' (interface=RunProgress)"]);
    expect(walk({ ...listItem, stats: { ...stats, extra_s: 1 } }, "ReviewListItem", "")).toEqual([
      "stats: unknown server field 'extra_s' (interface=Stats)",
    ]);
    expect(
      walk({ ...checkResult, warnings: [{ ...warnings[0], extra_w: true }] }, "CheckResult", ""),
    ).toEqual(["warnings[0]: unknown server field 'extra_w' (interface=RunWarning)"]);
  });

  it("the review_in_flight 429 maps to a rate-limit error with retryAfter", () => {
    const err = mapResponseToError(
      429,
      JSON.stringify(loadFixture("error_review_in_flight_429.json")),
      {},
    );
    expect(err).toBeInstanceOf(LenzRateLimitError);
    expect(err.code).toBe("review_in_flight");
    expect((err as LenzRateLimitError).retryAfter).toBe(60);
  });

  it("the extract_daily_limit 429 still maps with its own wait", () => {
    const err = mapResponseToError(
      429,
      JSON.stringify({
        detail: "Daily limit.",
        code: "extract_daily_limit",
        reset_in_seconds: 3600,
      }),
      {},
    );
    expect(err).toBeInstanceOf(LenzRateLimitError);
    expect((err as LenzRateLimitError).retryAfter).toBe(3600);
  });

  for (const code of ["capacity", "upstream_unavailable"]) {
    it(`a 503 ${code} maps to LenzUpstreamUnavailableError`, () => {
      const err = mapResponseToError(
        503,
        JSON.stringify({ detail: "Busy.", code, retry_after: 90 }),
        {},
      );
      expect(err).toBeInstanceOf(LenzUpstreamUnavailableError);
    });
  }
});

// The same recordings in both response shapes (`fixtures/shapes/`): every key
// either shape sends is one the SDK's types name.
describe("contract, both response shapes", () => {
  const SHAPES_ROOT = join(__dirname, "fixtures", "shapes");
  const IFACE_BY_PREFIX: Array<[string, string]> = [
    ["assess__", "AssessResponse"],
    ["extract__", "ExtractedClaims"],
    ["verify__status_", "TaskStatus"],
    ["verify__verification_200", "Verification"],
    ["review__get_", "ReviewFull"],
    ["citecheck__get_", "Citecheck"],
    ["verify__cancel_200", "CancelResult"],
    ["review__cancel_200", "ReviewFull"],
    ["citecheck__cancel_200", "Citecheck"],
    ["account__me_usage_", "Usage"],
  ];
  for (const shape of ["legacy", "canonical"]) {
    for (const file of readdirSync(join(SHAPES_ROOT, shape)).sort()) {
      const name = file.replace(/\.json$/, "");
      const iface = IFACE_BY_PREFIX.find(([prefix]) => name.startsWith(prefix))?.[1];
      if (!iface) continue;
      it(`${shape}/${name} → ${iface} has no unknown fields`, () => {
        const recorded = JSON.parse(readFileSync(join(SHAPES_ROOT, shape, file), "utf-8")) as {
          status: number;
          body: unknown;
        };
        if (recorded.status >= 400) return;
        expect(walk(recorded.body, iface, "")).toEqual([]);
      });
    }
  }
});
