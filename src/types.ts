/**
 * TypeScript types mirroring the public Lenz API response surface.
 *
 * Hand-written to match `lenz/api/schemas/public_api.py` server-side;
 * cross-language invariant — the Python SDK has equivalent Pydantic
 * models, and `test/contract.test.ts` validates both against the same
 * frozen JSON fixtures.
 *
 * Types are intentionally permissive (`?` on most fields, no
 * `noUncheckedIndexedAccess`-tight discriminated unions) so a minor
 * server addition doesn't break customer deserialisation.
 *
 * Vocabulary (applies across every claim-shaped response):
 *   - claim       : string         — the framed claim text
 *   - verdict     : string         — "True" | "Mostly True" | "Mixed" | "Mostly False" | "False";
 *                                    a verification can also read "No Public Record" (see `VerificationVerdict`);
 *                                    "Error" is only a failed /assess row's legacy placeholder
 *   - confidence  : string         — "high" | "medium" | "low" (categorical)
 *   - lenz_score  : number | null  — integer 1–10 (deep / list; /assess omits); null on "No Public Record"
 */

import type { LenzError } from "./errors.js";

export interface SuppliedSource {
  /** Full text content of the source document. */
  text: string;
  /** Canonical source URL. */
  url?: string;
  /** DOI identifier (e.g. 10.1038/s41586-020-2649-2). */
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

export interface Source extends RawBody {
  source_name?: string;
  title?: string;
  url?: string;
  /**
   * The passage around the quoted sentence(s) on the source page, in the
   * page's own language: up to ~2,000 characters, and it may contain line
   * breaks. `…` marks a cut paragraph, ` … ` separates two passages.
   */
  snippet?: string;
  /**
   * The language of `snippet`, the source page's own language, when it is not
   * English, as an ISO 639-1 code (e.g. `"uk"`, `"pt"`); `null` for English
   * or unknown. Absent on responses from an API that predates it.
   */
  snippet_language?: string | null;
  date?: string;
  /** Origin of the source: `"web"` (default) or `"supplied"`. */
  origin?: "web" | "supplied";
}

/**
 * An evidence item supporting or refuting a claim.
 * Alias for {@link Source}.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Evidence extends Source {}

/** Legacy pro/con debate entry retained only for historical verification records (adversarial debate is retired). */
export interface DebateSide extends RawBody {
  role?: string;
  argument?: string;
  rebuttal?: string;
}

/**
 * One reviewer's structured assessment.
 *
 * Current verifications carry three reviewers, `Reviewer A` to `Reviewer C`,
 * all running the same checks over the evidence, plus `Reviewer D` and
 * `Reviewer E` when those three disagree. Their `focus_area` reads
 * `"Sources, evidence fit and wording"`.
 *
 * Older verifications carry specialist panelists instead, one warning
 * category each: logical fallacies (Logic Examiner), precision issues
 * (Precision Analyst), weakest sources (Source Auditor) and, before 2026-06,
 * missing context (Context Analyst).
 */
export interface Assessment extends RawBody {
  /** A display value, not a stable key — don't branch on it. */
  panelist_name?: string;
  focus_area?: string;
  /** Reviewer-level 1-10 sub-score, distinct from the top-level `lenz_score`. */
  score?: number | null;
  reasoning?: string;
  /**
   * The source issues, evidence gaps and precision issues this reviewer
   * found, in one list. On an older verification, the one category that
   * panelist covers.
   */
  warnings?: string[];
}

export interface Audit extends RawBody {
  adjudication_summary?: string;
  assessments?: Assessment[];
  debate_pro?: DebateSide | null;
  debate_con?: DebateSide | null;
  panel_agreement?: string;
}

/** A web source cited by the verification panel in {@link VerificationTrace}. */
export interface TraceSource extends RawBody {
  title: string;
  url: string;
  source_name: string;
}

/** Compact summary of how a completed verification reached its verdict. */
export interface VerificationTrace extends RawBody {
  sources_researched: number;
  evidence_count: number;
  key_sources: TraceSource[];
  panel_verdicts: VerificationVerdict[];
}

/** One claim a `multi_claim` pause offers. */
export interface CandidateClaim extends RawBody {
  /** The claim. */
  claim?: string;
  /** @deprecated Read `claim`; the same text. */
  text?: string;
}

/**
 * The part of an answer's body a result (or an object nested in one) was read
 * from, exactly as the API sent it.
 *
 * `raw` is a getter that is not an own enumerable key: it does not show in
 * `JSON.stringify`, `Object.keys`, a spread or a deep-equal, and each read
 * returns a fresh deep copy (change it freely). It is the same whatever
 * `legacyAliases` says, so it never carries a 2.x name or default the SDK
 * adds. A result holds the whole body; every object nested in it that the
 * body also holds at the same place holds its own part (`out.claims[0].raw`,
 * `status.result.raw`, a review row's `assessment.raw`, ...). A review or
 * citation-check receipt read from a 409 that names the job holds that 409's
 * body. It is `undefined` on what the SDK built itself (a batch wait's result
 * rows, whose `verification` and `status_detail` carry their own; a default
 * the SDK filled in). An object that carries its own `raw` key keeps it.
 */
export interface RawBody {
  readonly raw?: Record<string, unknown>;
}

/**
 * The HTTP answer a top-level result was read from (since 3.2): its status
 * (`202` for a receipt, `200` for a read) and its headers, names in lower case
 * (`out.headers?.["location"]`, `out.headers?.["retry-after"]`), the same
 * record errors carry as `err.headers`.
 *
 * Like `raw`, both are non-enumerable: they do not show in `JSON.stringify`,
 * `Object.keys`, a spread or a deep-equal. Each read of `headers` is a fresh
 * copy. Only the result that is one answer's body carries them: an object
 * nested in it (`out.claims[0]`, `status.result`, a wait's verification) and a
 * result the SDK built (a `verifyBatchAndWait` row) do not. A `review` /
 * `citecheck` receipt settled by a 409 that names the job carries that 409's.
 * An object that carries its own key of either name keeps it.
 */
export interface ResponseMeta {
  readonly httpStatus?: number;
  readonly headers?: Record<string, string>;
  /** True when the server returned a stored idempotent replay without starting new work. */
  readonly idempotentReplayed?: boolean;
}

/**
 * {@link ResponseMeta} with `httpStatus` and `headers` required: what a
 * top-level call's result always carries (since 3.2), so code reading
 * `out.httpStatus` / `out.headers` needs no guard. Nested objects, a wait's
 * verification and a `verifyBatchAndWait` row keep the optional
 * {@link ResponseMeta}. `getStatus` and `verifyBatch`, the methods the waits
 * call through (and that 2.x code overrides), keep their plain types; their
 * results carry both at runtime.
 */
export interface ResultMeta {
  readonly httpStatus: number;
  readonly headers: Record<string, string>;
  /** True when the server returned a stored idempotent replay without starting new work. */
  readonly idempotentReplayed?: boolean;
}

/** A top-level call's result: `T` with {@link ResultMeta}. Since 3.2. */
export type Result<T> = T & ResultMeta;

/**
 * Full verification report — returned by `verifyAndWait`,
 * `verifications.get`, the `/verify/status/{task_id}` polling endpoint,
 * and the webhook payload.
 *
 * The verdict block is FLAT at top level (was nested `Verdict` object
 * pre-unify). `created_at` + `modified_at` are the only timestamp
 * fields on the API surface — editorial `published_at` is internal-only.
 *
 * 1.1.0: dropped `url` and `visibility`. API claims are private by
 * default and referenced by `verification_id` only. Cache-hit on
 * another customer's claim is transparent — the customer always sees
 * their own `verification_id`.
 *
 * Later: `visibility` returns — "private" | "unlisted" | "public". It
 * echoes what you set on submit ("private"/"unlisted" are settable;
 * "public" can only be read, for listed claims). `url` returns as the
 * address of the verification's page on lenz.io (`null` when there is no
 * page).
 */
export interface Verification extends RawBody, ResponseMeta {
  verification_id?: string;
  claim?: string;
  /** "private" | "unlisted" | "public". Read-back of the claim's visibility. */
  visibility?: string;
  /**
   * "standard" | "low". Read-back of the depth the verdict was actually
   * produced with — a "low" request served from cache reads "standard".
   * Absent on servers that predate the field.
   */
  depth?: string;
  presumed_intent?: string;
  // Verdict block (flat)
  /**
   * The five labels, or `"No Public Record"`: no public record would show
   * this claim, so the sources found do not settle it. A completed check with
   * that verdict has `lenz_score: null` and a `confidence` band; see
   * {@link VerificationVerdict}, {@link isNoPublicRecord} and {@link hasScore}.
   */
  verdict?: VerificationVerdict | Verdict | (string & NonNullable<unknown>);
  confidence?: Confidence | (string & NonNullable<unknown>);
  lenz_score?: number | null; // integer 1–10; null on "No Public Record"
  /**
   * The analysis's key finding: one declarative sentence stating the
   * most important fact it established (2.6.0). "" on legacy claims
   * that were never backfilled.
   */
  key_finding?: string;
  executive_summary?: string;
  warnings?: string[];
  sources?: Source[];
  audit?: Audit;
  created_at?: string | null;
  /**
   * When the verification finished.
   */
  completed_at?: string | null;
  /**
   * @deprecated Read `completed_at`. The completion time when the
   * verification finished on a later UTC calendar day than `created_at`,
   * else `null`. Computed from `created_at` and `completed_at` when the
   * server sends only those.
   */
  modified_at?: string | null;
  /**
   * The address of the verification's page on lenz.io (as distinct from
   * `AssessClaim.verification_url`, which is the API endpoint, and
   * `Source.url`, which is a cited source). Opens for the account that ran
   * the check, signed in; anyone with the link can open it when `visibility`
   * is `"unlisted"`. `null` when there is no page; absent on a response from
   * a server that predates the field.
   */
  url?: string | null;
  /**
   * Output language (ISO 639-1). Always populated when the SDK is
   * current; `?` is kept for resilience against older / mocked payloads
   * that may omit the field. Verdict / status enums stay
   * English regardless of language.
   */
  language?: string;
  /**
   * Warranty state for YOUR account over this analysis.
   *
   * Absent for two reasons that are NOT "this verdict does not qualify": Lenz
   * is not operating the warranty, or the call was unauthenticated
   * (`verifications.get` accepts anonymous callers, and an anonymous caller
   * has no account for a warranty to attach to). A verdict that does not
   * qualify carries the block with `status: "uncovered"` and the reasons why.
   */
  coverage?: Coverage | null;
  /**
   * A suggested rewrite of `claim` that this verification's findings
   * support, to use in place of the original sentence. It has not been
   * verified itself: before using it, review it or run it through
   * `client.verify({ claim })`.
   *
   * `null` for a true claim, when no correction is established, and on
   * verifications that predate the field. Absent on responses from an API
   * that predates it, so read it as `v.suggested_rewrite ?? null`. On every
   * verification, single or listed (`VerificationListItem` carries it too).
   *
   * It answers the same question the claim answers: it may replace the
   * claim's subject when the subject is the wrong part, negates the claim
   * when the findings establish it is false but name no right answer, and is
   * `null` when the findings only find no support. `assess` rows carry their
   * own (`AssessClaim.suggested_rewrite`, with `suggestRewrite: true`).
   */
  suggested_rewrite?: string | null;
  /** Compact summary of how this verification reached its verdict, or `null` when unavailable. */
  trace?: VerificationTrace | null;
}

/**
 * Closed set of `coverage.status` values. Exported for exhaustive matching;
 * the field itself stays `string` so the SDK never rejects a status the
 * server adds after this release was cut.
 */
export type CoverageStatus = "covered" | "uncovered" | "pending_timestamp";

/**
 * Closed set of `coverage.reasons` values — why a verdict is NOT covered.
 * Deliberately smaller than the internal gate's vocabulary: `plan` is
 * actionable, `account` means the account turned certificates off
 * (a verification that already carries one keeps it), `verdict` is a product
 * rule you design around, `depth` is kept in the wire enum for historical
 * records (completed fact checks can qualify regardless of execution path),
 * `quality` covers everything you can neither act on nor define, and
 * `withdrawn` / `issue_failed` are statements about Lenz rather than about
 * your statement.
 */
export type CoverageReason =
  | "plan"
  | "account"
  | "depth"
  | "verdict"
  | "quality"
  | "withdrawn"
  | "issue_failed";

/**
 * Whether this verdict carries Lenz's warranty, for YOUR account.
 *
 * It describes the pair (your account, this analysis), not the analysis
 * alone — two accounts can hold two certificates over one cached verdict, so
 * the block you see is never another customer's.
 *
 * `reasons` is empty exactly when `status` is not `"uncovered"`.
 *
 * The money fields are three, not two: `currency` is ISO 4217 and the amounts
 * are integers in **major units** — `cap: 10000` means ten thousand, not a
 * hundred. They are contract figures, not amounts a payment processor
 * charges. Read `currency`; do not assume EUR.
 */
export interface Coverage extends RawBody {
  status?: string;
  reasons?: string[];
  certificate_id?: string | null;
  certificate_url?: string | null;
  /**
   * The date the verdict is warranted AS OF — the analysis time, not the
   * issue time. `null` when there is no certificate.
   */
  as_of?: string | null;
  currency?: string;
  cap?: number;
  aggregate?: number;
  terms_version?: string;
}

/**
 * The signed warranty certificate, byte-identical to the public document.
 *
 * Everything needed to verify the record **without Lenz**: `leaf` is the
 * digest the `signature` is over, `anchors` carries the qualified
 * (RFC 3161 / eIDAS) timestamp and the OpenTimestamps receipt, and
 * `verifier_url` / `keys_url` point at the open-source checker and the
 * published keys.
 *
 * A withdrawn certificate is still served — it is the record of what was
 * warranted, and `withdrawn_at` is on it.
 */
export interface Certificate extends RawBody, ResponseMeta {
  /**
   * A NUMBER on the wire, unlike `record_version` which is a string. Not a
   * tidy asymmetry, but it is what the server sends: `record_version` is part
   * of the signed leaf and has always been a string, while `document_version`
   * versions the envelope around it.
   */
  document_version?: number;
  certificate_id?: string;
  record_version?: string;
  /**
   * The signed payload: the exact statement, verdict, warnings, sources and
   * caps. This is what the leaf is computed over — treat it as opaque and
   * hand it to the verifier rather than reconstructing it.
   */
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
  /** Canonical verdict label recorded on the certificate. */
  verdict: AccuracyVerdict | (string & NonNullable<unknown>);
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

/**
 * Compact item for the verifications list endpoint and the public
 * library list. Slim shape — no `visibility` (the detail has it)
 * (1.1.0).
 */
export interface VerificationListItem extends RawBody {
  verification_id?: string;
  claim?: string;
  /** The five labels, or `"No Public Record"` (`lenz_score` is then `null`). */
  verdict?: VerificationVerdict | Verdict | (string & NonNullable<unknown>);
  confidence?: Confidence | (string & NonNullable<unknown>);
  lenz_score?: number | null;
  /** The analysis's key finding (2.6.0). See `Verification.key_finding`. */
  key_finding?: string;
  executive_summary?: string;
  created_at?: string | null;
  /** See `Verification.completed_at`. */
  completed_at?: string | null;
  /** @deprecated Read `completed_at`. See `Verification.modified_at`. */
  modified_at?: string | null;
  /** The address of the verification's page on lenz.io, or `null` when there is no page. See `Verification.url`. */
  url?: string | null;
  /** Output language (ISO 639-1). See `Verification.language`. */
  language?: string;
  /**
   * A suggested rewrite of `claim`, not verified itself. `null` on a true
   * claim and on older rows. See `Verification.suggested_rewrite`.
   */
  suggested_rewrite?: string | null;
}

export interface VerificationList extends RawBody, ResponseMeta {
  items: VerificationListItem[];
  total: number;
  page: number;
  page_size: number;
}

/**
 * Outcome of an `extract` call.
 *
 * - `ready` — claims were found (and, when a `focus` was given, at least one
 *   claim fell within it).
 * - `not_a_claim` — the text contains no verifiable factual claim at all.
 * - `no_match` — claims were found, but none fall within the `focus`. The
 *   unfocused list is never substituted; widen the focus and call again.
 *
 * The `string & NonNullable<unknown>` arm preserves autocomplete for the
 * known values while tolerating any future status the server adds (same
 * trick as `FailureClass`).
 */
export type ExtractStatus = "ready" | "not_a_claim" | "no_match" | (string & NonNullable<unknown>);

/**
 * One place in the text as sent: where a claim is made (`extract({ locate:
 * true })`, a review's claim rows and `more_claim_locations`) or where a
 * citation's statement sits (review and citation-check citation rows).
 *
 * `start` and `end` index the text AS SENT, in Unicode code points (not
 * UTF-16 code units, not bytes); `end` is exclusive. JavaScript's
 * `text.slice(start, end)` counts UTF-16 units and shifts after an emoji or
 * any other character outside the Basic Multilingual Plane. Slice by code
 * point instead:
 *
 * ```ts
 * Array.from(text).slice(start, end).join("");
 * ```
 *
 * Both are `null` when the text sent was a URL: the page is not returned, so
 * there is nothing to index. `text` is the passage as it appears in the
 * text; `null` on a citation's position, whose row carries the statement.
 */
export interface Position extends RawBody {
  start: number | null;
  end: number | null;
  text: string | null;
}

/**
 * Where the submitted text makes one returned claim.
 *
 * `claim` is exactly as returned. `positions` is every place the text makes
 * it, in text order: at least one, at most 10. `null` only when that claim
 * could not be placed; on `/extract` every returned claim is placed.
 */
export interface ClaimLocation extends RawBody {
  claim: string;
  positions: Position[] | null;
  /** 0-based statement index in the parent review (`more_claim_locations` on `/reviews/{id}`). */
  index?: number | null;
}

/** Alias for {@link ClaimLocation} used by `ReviewEnvelope.more_claim_locations`. */
export type MoreClaimLocation = ClaimLocation;

/**
 * One claim `extract` found, with where the text makes it (`positions`,
 * `null` unless the call set `locate: true` and the claim was placed).
 */
export type ExtractedClaim = ClaimLocation;

/**
 * One statement extracted from a document (`extract`), with its character spans
 * when `locate: true`.
 */
export interface ExtractedStatement extends RawBody {
  statement: string;
  positions?: Position[] | null;
}

export interface ExtractedClaims extends RawBody, ResponseMeta {
  /**
   * `"ready"`, `"not_a_claim"` or `"no_match"`. The API's newer response
   * shape says `"no_checkable_claim"` for nothing checkable; the SDK reports
   * it as `"not_a_claim"`, so code written against this value keeps working.
   */
  status?: ExtractStatus;
  /**
   * Statements found in the input, most check-worthy first: one entry for one
   * statement, `[]` for none. Each carries `positions` when `locate: true`.
   */
  statements?: ExtractedStatement[];
  /**
   * Every claim found, in order: one entry for one claim, `[]` for none.
   * Each carries `positions` (see {@link ClaimLocation}).
   * @deprecated Read `statements` instead.
   */
  claims?: ExtractedClaim[];
  /** @deprecated Read `statements[0].statement`. The first claim, `""` for none. */
  claim?: string;
  /** @deprecated Read `statements`. Every claim when there are several, `[]` for one. */
  identified_claims?: string[];
  /**
   * @deprecated Always empty since 2026-09-12. Kept because the server still
   * sends the key.
   */
  candidate_claims?: string[];
  presumed_intent?: string;
  original_input?: string;
  /**
   * The language the claims are written in (ISO 639-1, e.g. `"de"`), never
   * `"auto"`: the code that was used, whether you named it, asked for `"auto"`
   * or omitted `language` (English). Pass it on to `assess` or `verify` as
   * `language` to keep a chain in one language. Optional because a replayed
   * response stored before the field existed lacks it; read it as
   * `out.language ?? "en"`.
   */
  language?: string;
  /**
   * Where the text makes each returned claim, when the call set
   * `locate: true`: one entry per returned claim, in the order of
   * `identified_claims` (one entry for a single `claim`).
   *
   * `[]` when every claim was left out (`status` is then `"not_a_claim"`);
   * `null` when `locate` was not set (or `false`), when the extraction found no claims,
   * or when the claims could not be located (the list is then returned
   * unfiltered). Offsets are code points — see {@link Position}.
   * Optional only so a response from an API that predates the field still
   * fits; read it as `out.locations ?? null`.
   *
   * @deprecated Read `claims[i].positions`. When the server sends only
   * `claims`, this is built from them: one entry per claim, in order, if
   * every claim has `positions`; `[]` if the call set `locate: true` and no
   * claim came back; otherwise `null`.
   */
  locations?: ClaimLocation[] | null;
}

/** Alias for {@link ExtractedClaims}. */
export type ExtractResult = ExtractedClaims;

/** Alias for {@link ExtractedClaims}. */
export type ExtractResponse = ExtractedClaims;

/** A page looked at while assessing a claim: its title and link. */
export interface SearchedPage extends RawBody {
  title: string;
  url: string;
}

/**
 * Per-claim entry in an `AssessResponse.claims` list.
 *
 * Lean shape by design — no model_votes, no panel identity. The
 * `verification_url` (when present) points at the full payload at
 * `GET /api/v1/verifications/{id}` for callers that want citations and
 * the full audit trail.
 *
 * A vague item is assessed on its most likely reading, which `claim`
 * carries.
 */
export interface AssessClaim extends RawBody {
  claim?: string;
  /** Output language (ISO 639-1). Echoes the request's language. */
  language?: string;
  /**
   * `"completed"` (the row has a verdict) or `"failed"` (it has none;
   * `failure` says why). Branch on this rather than on `verdict === "Error"`.
   */
  status?: "completed" | "failed" | (string & NonNullable<unknown>);
  /**
   * "True" | "Mostly True" | "Mixed" | "Mostly False" | "False",
   * `"No Public Record"` when the reviewers found no public record that
   * would show the claim (`confidence` `"medium"` or `"low"`, no
   * `suggested_rewrite`), and `"Error"` on a failed row (kept for existing
   * code: read `status`).
   * On a client made with `legacyAliases: false`, a failed row's verdict is
   * `null`, as the API sends it (not in this type, so that code reading it
   * as a string keeps compiling: check `status` first).
   *
   * @deprecated The `"Error"` value will be removed in a future major release
   * (4.0). Read a failed row from `status === "failed"` and its `failure`
   * block (`code`, `retryable`).
   */
  verdict?: Verdict | (string & NonNullable<unknown>);
  /**
   * "high" | "medium" | "low"; `"low"` on a failed row (read `status`).
   * `null` there with `legacyAliases: false` (as for `verdict`).
   */
  confidence?: Confidence | (string & NonNullable<unknown>);
  /**
   * Why a failed row has no verdict: `code` (`no_checkable_claim`,
   * `upstream_unavailable`, `internal`, an open set; resend a row when
   * `retryable` is true), `detail`, `hint`, `failure_class`, `retryable`,
   * `docs_url`. `null` on a row with a verdict. Fields the server did not
   * send read `null`. An assessment whose reviewers did not reach an answer
   * is a failed row (free, `upstream_unavailable`, retryable), never a
   * `"No Public Record"` row.
   */
  failure?: ReviewFailureBlock | null;
  /**
   * Other claims found in this item that were NOT assessed: a compound item
   * is assessed on its main claim. Send these as their own items. Else `[]`.
   */
  more_claims?: string[];
  verification_url?: string | null;
  /**
   * The reasoning of a reviewer who agrees with the panel's verdict. A
   * reviewer's note, not a checked source; for sourced evidence, call
   * `verify`. Optional: `null` on an `"Error"` row, and absent on a response
   * replayed from before the API added it.
   */
  rationale?: string | null;
  /** @deprecated Always null. Kept so code that reads it keeps working. */
  dissent?: string | null;
  /**
   * The pages consulted for the claim, as title and
   * link. `[]` when there is nothing to show and on a failed row; absent on a
   * response replayed from before the API added it, so read it as
   * `row.searched_pages ?? []`. What the pages say has not been checked: for
   * sourced evidence, call `verify`.
   */
  searched_pages?: SearchedPage[];
  /**
   * The claim with its wrong part corrected, when the request set
   * `suggestRewrite: true` and the check found the claim `"False"` or
   * `"Mostly False"` with high confidence. `null` when not requested,
   * outside that, or when there was no correction to write; absent on a
   * response replayed from before the API added it, so read it as
   * `row.suggested_rewrite ?? null`. Written from the assessment's reasoning
   * and not itself verified: review it, or run it through `verify`, before
   * using it.
   */
  suggested_rewrite?: string | null;
  /**
   * Why this row has no verdict — set only when `status === "failed"`:
   * `no_claim` | `framing_failed` | `upstream_unavailable` | `timeout`
   * (`failure.code` says `no_checkable_claim` for the first).
   * `null` on a verdict row. Failed rows are free.
   *
   * An OPEN set, deliberately typed `string` rather than a union: the API may
   * add a cause in a minor version, so branch on the ones you know and fall
   * through on the rest.
   *
   * Worth resending as-is: `upstream_unavailable` (a provider was down) and
   * `timeout` (the call ran out of its time budget before this item was done —
   * fewer items per call makes it less likely). `framing_failed` is
   * deterministic, so retrying the same text will not help (a provider
   * outage comes back as `upstream_unavailable` instead); `no_claim` wants a
   * different input. Read `hint`.
   *
   * @deprecated Read `failure.code` (which says `no_checkable_claim` where
   * this says `no_claim`).
   */
  error_code?: string | null;
  /**
   * @deprecated Always empty since 2026-09-12, when the `ambiguous` cause
   * that filled it was retired. Kept because the server still sends the key.
   */
  candidate_claims?: string[];
  /** @deprecated Read `more_claims`; the same list. */
  identified_claims?: string[];
  /**
   * One sentence on what to send next. Set on every Error row and on a
   * row with non-empty `identified_claims`; `null` on a plain verdict row.
   *
   * @deprecated On a failed row read `failure.hint`; on a completed row that
   * assessed only the main claim of a compound item, read `more_claims`
   * (the claims left unassessed). When the server sends neither this field
   * nor the old one, it is built from those: the failure's hint, a fixed
   * sentence for a row with `more_claims`, else `null`.
   */
  hint?: string | null;
}

/**
 * Output of `POST /assess`.
 *
 * Single form (`claim`): `claims` is one entry per claim found in the
 * input — up to 20, at 1 check each. A text that makes more claims than one
 * call checks gets its most check-worthy 20 checked and the rest listed in
 * `more_claims`, unchecked and free: send them back with `assess({ claims })`,
 * 20 a call, to check them. `failure` is set when the input holds no checkable
 * claim.
 *
 * List form (`claims`): exactly one entry per item sent, in the order
 * sent. An item that could not be given a verdict is still in position,
 * with `status: "failed"` and a `failure` (`code`, `hint`) saying why; the
 * body's `failure` is `null`.
 *
 * When `claims` is empty (single form), `failure.code` is
 * `'no_checkable_claim'`: the input holds no checkable claim (a vague input
 * is assessed on its most likely reading instead).
 */
export interface AssessResponse extends RawBody, ResponseMeta {
  /**
   * `"ok"` (at least one row has a verdict), `"error"`, or, when the input
   * holds nothing checkable, `"no_checkable_claim"`. Passed through as the server sent it;
   * absent from servers older than the field.
   */
  status?: string;
  claims: AssessClaim[];
  /**
   * Why the single form found nothing to assess (`code`, `detail`, `hint`,
   * ...); `null` otherwise.
   */
  failure?: ReviewFailureBlock | null;
  /** @deprecated Read `failure.detail`. */
  error?: string | null;
  /** @deprecated Read `failure.code` (`no_checkable_claim` where this says `no_claim`). */
  error_code?: string; // '' | 'no_claim'
  /**
   * @deprecated Always empty since 2026-09-12. Kept because the server still
   * sends the key.
   */
  candidate_claims?: string[];
  /**
   * Single form: the claims found past the ones checked, most check-worthy
   * first. `[]` otherwise. Absent from servers older than this field, so read
   * it as `more_claims ?? []`.
   */
  more_claims?: string[];
}

export interface TaskAccepted extends RawBody, ResponseMeta {
  task_id: string;
  /** The claim this task checks (on `verifyBatch` / `select` items). */
  claim?: string;
  /** @deprecated Read `claim`; the same text. */
  claim_text?: string;
}

export interface BatchAccepted extends RawBody, ResponseMeta {
  batch_id: string;
  items: TaskAccepted[];
}

/**
 * Where a running verification has got to. Advisory — never results.
 *
 * `step` is one of `starting` / `framing` / `research` / `adjudication`
 * (the wire step name for Panel Review) / `conclusion` across the four-stage
 * pipeline (historical records may also report `debate`). It is typed
 * `string`, not a union: an SDK that hard-rejects a stage the server adds
 * later is worse than one that passes it through.
 *
 * `index` is the 1-based stage position (0 while `starting`) out of `total`;
 * read `total` off the response rather than hard-coding it. It is stage
 * POSITION, not elapsed work — the stages are uneven, so a bar driven by it
 * sits on `research` for roughly half the run.
 *
 * `poll_after_seconds` is how long to wait before looking again;
 * `verifyAndWait` honours it for you. `elapsed_seconds` is how long the run
 * has been going — a measurement, not an estimate of what is left.
 */
export interface Progress extends RawBody {
  step: string;
  index?: number;
  total?: number;
  elapsed_seconds?: number;
  poll_after_seconds?: number;
}

/**
 * What `cancel(taskId)` returns. `cancelled: true` means the run is cancelled,
 * by this call or an earlier one (a repeat answers `true` again), with
 * `status: "cancelled"`. `cancelled: false` means it was not cancelled and
 * nothing changed: `status` is the run's status, normally `completed` or
 * `failed`. A task that `select` already resolved answers `cancelled: false`
 * with `needs_input`; cancel the task ids `select` returned.
 */
export interface CancelResult extends RawBody, ResponseMeta {
  task_id: string;
  cancelled: boolean;
  status: TaskStatus["status"];
}

export interface TaskStatus extends RawBody, ResponseMeta {
  /**
   * `cancelled` is terminal: the task was stopped elsewhere (the website's
   * Stop button, another process). The original API shape reports the same as
   * `failed` with failure class `cancelled`.
   */
  status: "processing" | "needs_input" | "completed" | "failed" | "cancelled";
  /**
   * Echoed on every status shape since 2026-09, so a caller polling several
   * verifications in one loop can tell the replies apart. Older servers
   * omit it.
   */
  task_id?: string;
  /** On `needs_input`: `multi_claim`, the only reason. */
  reason?: string;
  /**
   * Present on `processing`; absent on every terminal shape (the server
   * omits unset fields). Was `Record<string, unknown>` up to 2.10.0 — the
   * runtime value is unchanged, so this is a compile-time narrowing only.
   */
  progress?: Progress;
  result?: Verification | null;
  claims?: CandidateClaim[];
  /**
   * @deprecated Always empty: its producer was retired and the API no longer
   * sends it. Read `claims`.
   */
  candidates?: string[];
  /**
   * On a `failed` status, why: `code` (`no_checkable_claim` |
   * `upstream_unavailable` | `internal` | `cancelled`), `detail` (one sentence), `hint`, `failure_class`,
   * `retryable`, `docs_url`.
   */
  failure?: ReviewFailureBlock | null;
  /**
   * @deprecated Read `failure.detail`. The diagnostic sentence on a
   * `failed` status; read precedence is `error || failure_detail ||
   * failure_reason`.
   */
  error?: string;
  /**
   * @deprecated Read `failure.code`. The same cause in its original words
   * (`not_a_claim` where `failure.code` says `no_checkable_claim`).
   */
  failure_reason?: string;
  /**
   * @deprecated Read `failure.detail`. The diagnostic sentence on a `failed`
   * status.
   */
  failure_detail?: string;
  /**
   * WHY it failed — closed set (`upstream_unavailable` | `invalid_input` |
   * `cancelled` | `internal`; `insufficient_evidence` only in `2026-05-13`) —
   * and the derived retry signal (true iff `upstream_unavailable`). Rows
   * predating 2026-08 omit both.
   *
   * @deprecated On a `failed` status read `failure.failure_class`.
   */
  failure_class?: FailureClass;
  /** @deprecated On a `failed` status read `failure.retryable`. */
  retryable?: boolean;
  /**
   * On a `failed` status: the page explaining that `failure_class`.
   *
   * @deprecated On a `failed` status read `failure.docs_url`.
   */
  docs_url?: string;
  /**
   * One sentence on how to resolve the interrupt: what was unclear and that
   * `select` resolves it. This is the field to read on a `multi_claim`
   * `needs_input`; older servers omit it.
   *
   * On a `failed` status the same field repeats `failure.hint`, and in that
   * role it is deprecated: read `failure.hint` there.
   */
  hint?: string;
}

/**
 * Closed set of failure causes on a `failed` verification: in API version
 * `2026-10-11`, `upstream_unavailable` | `invalid_input` | `cancelled` |
 * `internal`. `insufficient_evidence` belongs to `2026-05-13` only (a run
 * without public record now completes with `verdict: "No Public Record"`);
 * it stays in the union so a body that still carries it reads. The
 * `string & NonNullable<unknown>` arm preserves autocomplete for the known
 * values while tolerating any future class the server adds (same trick as
 * `WebhookEventKind`).
 */
export type FailureClass =
  | "upstream_unavailable"
  | "insufficient_evidence"
  | "invalid_input"
  | "cancelled"
  | "internal"
  | (string & NonNullable<unknown>);

/**
 * Per-item outcome from `verifyBatchAndWait`.
 *
 * A client-side composition type — NOT a wire shape (the server never emits
 * it, so it has no contract fixture). One entry per task that
 * `POST /verify/batch` returned, in input order. Field names stay snake_case
 * to match the wire-shaped models (`TaskAccepted`, `Verification`).
 *
 * `status` is a client-side rollup:
 * - `completed`   — `verification` is set (and `status_detail` carries the raw poll).
 * - `needs_input` — paused for caller input; inspect `status_detail`.
 * - `failed`      — terminal failure (or completed-without-result); `status_detail` carries the diagnostic.
 * - `timeout`     — the deadline elapsed before this task reached a terminal state; `status_detail` is `undefined`.
 */
/**
 * One item of `verifyBatchAndWait`. A claim removed under its account's
 * retention period while the batch was polled reads `"failed"` with no
 * `status_detail`.
 */
export interface BatchItemResult {
  task_id: string;
  claim?: string;
  /** @deprecated Read `claim`; the same text. */
  claim_text?: string;
  status: "completed" | "needs_input" | "failed" | "timeout";
  verification?: Verification;
  status_detail?: TaskStatus;
  /**
   * On a `"failed"` row, the error that ended its polling (since 3.2): a
   * `LenzGoneError` (removed under the retention period), a
   * `LenzNotFoundError`, a `LenzApiVersionError`, or a
   * `LenzInvalidResponseError` for a poll that said the run ended but could
   * not be read (its `body` the poll as received, which `status_detail` also
   * holds). `undefined` on a run that failed on the server (read
   * `status_detail`) and on every other row. Non-enumerable: not in
   * `JSON.stringify`, a spread or a deep-equal.
   */
  readonly error?: LenzError;
}

/**
 * The account's credit balance — the one pool every capability spends from.
 *
 * Two buckets:
 * - the monthly allowance for the current plan, which resets at `resets_at`;
 * - `extra`, non-expiring credits from grants and top-ups, spent only once
 *   the allowance is gone.
 *
 * `remaining` is the sum of both and is what a call is checked against.
 * `total` and `used` cover the same two buckets, so `used + remaining` can
 * exceed nothing — read `remaining` when you want "can I make this call".
 *
 * Convert to calls with {@link Usage.costs}: `remaining / costs.verify` is
 * how many calls that capability still buys (1 check per action across current
 * capabilities). The legacy per-capability blocks on {@link Usage} perform
 * that division for existing callers.
 */
export interface UsageCredits extends RawBody {
  total: number;
  used: number;
  remaining: number;
  /** The non-expiring part of `remaining`: checks from signup/invitation grants and top-ups. */
  extra: number;
  /**
   * @deprecated Old name of {@link UsageCredits.extra}, the same number; read
   * `extra` instead. Kept for existing callers: `usage()` fills it from
   * `extra` when the server does not send it.
   */
  bonus: number;
  resets_at: string | null;
}

/**
 * One capability's share of the pool, projected into that capability's unit
 * (`verify` / `assess`, and historical `ask` when sent).
 *
 * These are **projections, not separate allowances**. Every billable capability draws
 * on the single check balance in {@link Usage.credits}, at the weight in
 * {@link Usage.costs} (1 check per action on current plans); spending on any
 * capability moves every projected block.
 *
 * - `quota_total` / `quota_remaining`: the pool's `total` / `remaining`
 *   divided by this capability's cost, floored.
 * - `quota_used`: derived as `quota_total - quota_remaining`, so
 *   `used + remaining === total` always holds.
 * - `bonus`: {@link UsageCredits.extra} in this capability's unit.
 * - `remaining`: equals `quota_remaining` (it already spans both buckets).
 */
export interface UsageCapacity extends RawBody {
  quota_used: number;
  quota_total: number;
  quota_remaining: number;
  /** {@link UsageCredits.extra}, in this capability's unit. */
  bonus: number;
  /**
   * @deprecated Alias of {@link UsageCapacity.bonus}; read `bonus` instead.
   * Kept for existing callers.
   *
   * It never meant the pool — before the single pool existed it meant this
   * capability's one-off top-up balance, which is what `bonus` reports.
   */
  credits?: number;
  remaining: number;
}

/** Daily `/extract` rate-limit counter (in addition to `costs.extract`). */
export interface UsageExtract extends RawBody {
  calls_today: number;
  daily_limit: number;
  unlimited: boolean;
}

/**
 * Returned by `GET /me/usage` — the account's check balance and per-action costs.
 *
 * User-facing plans and billing count **checks** (1 action = 1 check); the JSON
 * wire fields keep the `credits` and `costs` names for backward compatibility.
 *
 * ```ts
 * const u = await client.usage();
 * u.credits.remaining; // 1185 checks left in the account's balance
 * u.costs["verify"]; // 1 check per fact check
 * u.costs["citation"]; // 1 check per checked citation
 * u.costs["math"]; // 1 check per standalone /check item; inside /review, 1 per surfaced issue
 * u.costs["extract"]; // 1 check per uncached /extract call returning >= 1 statement
 * u.extract.calls_today; // daily /extract counter (1,000/day cap)
 * ```
 *
 * Cached results within the account's verdict cache (24 hours default, 1 hour
 * for time-sensitive statements) cost 0 checks, except when issuing a new
 * warranty certificate.
 */
export interface Usage extends RawBody, ResponseMeta {
  /**
   * The tier slug — `"free" | "plus" | "pro" | "scale"`. This is the
   * field to branch on; it is stable. The Pro plan's slug was `"developer"`
   * until 2026-09-15.
   */
  plan: string;
  /**
   * The same tier as display copy (`"Pro"`). Separate from
   * {@link Usage.plan} on purpose: this one is copy and may be reworded, so
   * comparing against it breaks on a rename that ought to be free. Empty
   * string on servers predating this field — fall back to `plan`.
   */
  plan_label: string;
  /**
   * @deprecated Read `credits.resets_at`, the same time. Kept for existing
   * callers: `usage()` fills it from `credits.resets_at` when the server
   * does not send it.
   */
  quota_resets_at: string | null;
  /**
   * The account's unified check balance (wire field name `credits`).
   */
  credits: UsageCredits;
  /**
   * Checks per action, keyed by capability name (`verify`, `assess`, `citation`,
   * `math`, `visual`, `logic`, `reference`, `extract`). Keys are the server's own, verbatim —
   * never rewritten by the SDK. New keys appear here without an SDK release.
   */
  costs: Record<string, number>;
  /**
   * @deprecated Parameter-dependent prices (emitted only on legacy `2026-05-13`
   * responses; omitted by `2026-10-11`, where `usage()` fills `{}` under the
   * default `legacyAliases: true` and leaves it `undefined` at runtime under
   * `legacyAliases: false` while keeping the 2.x/3.x TypeScript shape).
   */
  cost_options: Record<string, Record<string, Record<string, number>>>;
  /**
   * @deprecated Derive from {@link Usage.credits} and {@link Usage.costs}
   * instead. Kept for existing callers: `usage()` computes the block from
   * `credits` and `costs` when the server sends only those.
   *
   * ```ts
   * const left = Math.floor(u.credits.remaining / u.costs["verify"]!);
   * ```
   */
  verify: UsageCapacity;
  /** @deprecated See {@link Usage.verify}. */
  ask: UsageCapacity;
  /** @deprecated See {@link Usage.verify}. */
  assess: UsageCapacity;
  extract: UsageExtract;
  /**
   * Whether this key has a webhook signing secret provisioned. `POST /verify`
   * with a `webhook_url` is rejected without one, so callers that rely on
   * webhook delivery can check this up front. Reports existence only — the
   * secret value is never exposed here (shown once at rotation, never again).
   *
   * Optional: absent on servers predating this field, in which case it reads
   * as `undefined` (treat that as "unknown", not `false`).
   */
  has_webhook_secret?: boolean;
}

// ── Input shapes ──

export interface VerifyInput {
  /** The claim to check. A document is `text` (see `extract`); a claim is `claim`. */
  claim?: string;
  /** Accepted alias for `claim`; `claim` wins if both are given. */
  text?: string;
  sourceUrl?: string;
  webhookUrl?: string;
  /**
   * "private" (default, owner-only) or "unlisted" (readable by
   * verification_id and at its `/workbench/<id>` report URL, never listed in search).
   * Omitted from the request body when unset — the server applies its "private" default.
   */
  visibility?: "private" | "unlisted";
  /**
   * Output language (ISO 639-1). Omit for English (default). Supports 39
   * language codes (including `en`, `es`, `de`, `fr`, `it`, `pt`, `nl`, `sv`,
   * `da`, `no`, `fi`, `bg`, `sr`, `ko`, `pl`, `ru`, `uk`, `hi`, `ar`, and 20
   * more), or `"auto"` so the answer comes back in the language of the
   * submitted text. A concrete code always wins. Omitted from the request body
   * when empty so existing English callers keep byte-identical wire format.
   */
  language?: string;
  /**
   * Legacy `/verify` depth: `"standard"` (server default) or `"low"` (fewer
   * search queries); both cost 1 check. Omitted from the request body when
   * unset. Note that `/check` is adaptive and does not accept `depth`.
   */
  depth?: "standard" | "low";
  /** Caller-supplied source documents. */
  supplied_sources?: SuppliedSource[];
  /** Alias for `supplied_sources`. */
  suppliedSources?: SuppliedSource[];
  /**
   * Send an `Idempotency-Key` so a retry after a network drop or a client
   * timeout replays the first response instead of running the call twice.
   * Defaults to `true`, generating a random key per invocation that is reused
   * across this client's own retries. Set `false` to send none.
   */
  idempotency?: boolean;
  /**
   * Pin the `Idempotency-Key` yourself, so a retry from a different process
   * replays too. Wins over `idempotency`.
   */
  idempotencyKey?: string;
}

export type VerifyOptions = VerifyInput;

/**
 * Per-item shape for `verifyBatch`. All fields optional; the SDK accepts
 * plain objects at runtime — this interface exists purely for IDE
 * autocompletion (mirrors Python's `VerifyBatchItem` TypedDict).
 *
 * Fields are camelCase (`sourceUrl`, `webhookUrl`); the 2.x snake_case names
 * still work and are deprecated. Giving both spellings with different values
 * throws before anything is sent. A value 2.x ignored counts as not given:
 * `undefined` or `null`, an empty `sourceUrl`, an empty or blank `webhookUrl`.
 *
 * Precedence on conflicting language: per-item `language` overrides the
 * batch-wide `language` on `VerifyBatchInput`, which overrides the
 * implicit English default. SDK forwards both verbatim; server is
 * authoritative on the merge.
 */
export interface VerifyBatchItem {
  /**
   * The item's claim. `null` is accepted so a row read off another response
   * (e.g. `ReviewClaim.claim`) can be passed straight through.
   */
  claim?: string | null;
  /** Accepted alias for `claim`; `claim` wins if both are given. */
  text?: string | null;
  /** Output language (ISO 639-1). `"auto"` is not accepted. */
  language?: string;
  /** The page the claim came from, if any. */
  sourceUrl?: string;
  /**
   * Where this item's webhook goes; overrides the batch-wide `webhookUrl`.
   * An empty or blank value is not sent (the credential's default URL).
   */
  webhookUrl?: string;
  /** @deprecated Use `sourceUrl`. Still sent as before; must equal `sourceUrl` if both are given. */
  source_url?: string;
  /** @deprecated Use `webhookUrl`. Still sent as before; must equal `webhookUrl` if both are given. */
  webhook_url?: string;
  /**
   * @deprecated Has no effect: it is not sent. The batch is keyed as a whole
   * (`VerifyBatchInput.idempotencyKey`, generated per call by default).
   */
  idempotency_key?: string;
  /** Per-item "private" | "unlisted"; overrides the batch-wide default. */
  visibility?: "private" | "unlisted";
  /** Per-item "standard" | "low"; overrides the batch-wide default. */
  depth?: "standard" | "low";
  /** Caller-supplied source documents for this claim item. */
  supplied_sources?: SuppliedSource[];
  /** Alias for `supplied_sources`. */
  suppliedSources?: SuppliedSource[];
}

export type BatchClaimItem = VerifyBatchItem;

export interface VerifyBatchInput {
  claims: VerifyBatchItem[];
  /** Batch-wide webhook URL; per-item value (if set) overrides. */
  webhookUrl?: string;
  /** Batch-wide output-language default; per-item `language` overrides. `"auto"` is not accepted. */
  language?: string;
  /** Batch-wide "private" | "unlisted" default; per-item `visibility` overrides. */
  visibility?: "private" | "unlisted";
  /** Batch-wide "standard" | "low" default; per-item `depth` overrides. */
  depth?: "standard" | "low";
  /** Batch-wide caller-supplied source documents. */
  supplied_sources?: SuppliedSource[];
  /** Alias for `supplied_sources`. */
  suppliedSources?: SuppliedSource[];
  /**
   * Send an `Idempotency-Key` for the whole batch, so a retry after a network
   * drop or a client timeout replays the first receipt instead of starting
   * (and charging for) every claim again. Defaults to `true`, generating a
   * random key per call that is reused across this client's own retries.
   * Set `false` to send none.
   */
  idempotency?: boolean;
  /**
   * Pin the `Idempotency-Key` yourself, so a retry from a different process
   * replays too. Wins over `idempotency`.
   */
  idempotencyKey?: string;
}

export type VerifyBatchOptions = VerifyBatchInput;

/**
 * Input for `client.extract(input)`: factual statement extraction. Pulls
 * checkable factual statements for `client.check`; to check a whole document
 * across all verifiers, use `client.review` or `client.reviewFile`.
 */
export interface ExtractInput {
  /**
   * The text to pull verifiable claims out of, or a single public `http(s)`
   * URL to a web page, Google Doc, direct PDF URL (.pdf and arxiv.org/pdf/<id>), YouTube video, direct image (.png, .jpg, .webp), or direct audio (.mp3, .m4a, .wav, .ogg, .webm).
   */
  text: string;
  /**
   * Optional surrounding text for disambiguation only (1 to 1,500 Unicode
   * characters after trimming) — resolves pronouns, omitted subjects, or scope
   * in an excerpt. Omitted or `null` sends nothing. Claims are never extracted
   * from `context`. Not supported when `text` is a URL or on `extractFile`.
   */
  context?: string | null;
  /**
   * Language the claims are written in (ISO 639-1). Omit for English
   * (default). Or `"auto"`: the claims are written in the language of the
   * text (of the fetched page when `text` is a single URL); a short or
   * undetectable text gives English. A concrete code always wins. The code
   * used comes back as `ExtractedClaims.language`; pass it on to `assess` or
   * `verify` to keep a chain in one language.
   */
  language?: string;
  /**
   * Narrows the result to the claims this describes, e.g.
   * `"market size, growth and competitors"`. At most 300 characters — a
   * longer focus is rejected with a 422, never truncated.
   *
   * A focus can only select from the claims the extractor found: it cannot
   * add a claim, reword one, reorder them, change the output language, or
   * change what counts as a claim.
   *
   * When nothing matches, `status` is `"no_match"` and `identified_claims`
   * is empty — the unfocused list is never substituted. Widen the focus and
   * call again.
   *
   * A focused call costs the same single unit of the daily cap.
   */
  focus?: string;
  /**
   * Keep only the claims that can be traced directly back to the text, and
   * say where the text makes each one (`locations` on the result). A claim
   * found nowhere in the text, or found with a different figure, is left out;
   * a list that ends up empty answers `status: "not_a_claim"`. Locating adds
   * a few seconds.
   *
   * If the claims cannot be located, `locations` is `null` and the list is
   * returned unfiltered.
   *
   * Defaults to `false`. Sent only when set, so an explicit `false` is sent
   * and an omitted value leaves the server's default in charge.
   */
  locate?: boolean;
  /**
   * Per-call HTTP timeout. When omitted, `extract` waits at least 150s rather
   * than the client's default: a long input can take more than 30s to
   * extract.
   * @deprecated Pass it in the options argument: `extract(input, { timeoutMs })`.
   * Still honoured; the options argument wins when both are given.
   */
  timeoutMs?: number;
  /**
   * Send an `Idempotency-Key` so a retry after a network drop or a client
   * timeout replays the first response instead of running the call twice.
   * Defaults to `true`, generating a random key per invocation that is reused
   * across this client's own retries. Set `false` to send none.
   */
  idempotency?: boolean;
  /**
   * Pin the `Idempotency-Key` yourself, so a retry from a different process
   * replays too. Wins over `idempotency`.
   */
  idempotencyKey?: string;
}

/** Options for extracting claims from a document, image, or audio file via `POST /api/v1/extract/file`. */
export interface ExtractFileOptions extends RequestOptions {
  /**
   * The filename of the document, image, or audio file (e.g. `"report.docx"`, `"paper.pdf"`, `"chart.png"`, or `"recording.mp3"`).
   * Required when passing an `ArrayBuffer` or `Uint8Array`. For `Blob`,
   * defaults to `(blob as File).name` if present.
   */
  filename?: string;
  /**
   * Return extracted claims in the target language (ISO 639-1, e.g. `"de"`, or `"auto"`).
   * Omit for `"auto"` (the document's own language).
   */
  language?: string;
  /**
   * Narrow the result to the claims this focus describes (at most 300 characters).
   */
  focus?: string;
  /**
   * When `true`, return only claims traced back to the document with passage text
   * (`positions[i].text`, with `start`/`end` as `null`).
   */
  locate?: boolean;
  /**
   * First PDF page to read (1-indexed, inclusive, 1-300; PDF files only).
   */
  startPage?: number;
  /**
   * Last PDF page to read (1-indexed, inclusive, 1-300; PDF files only).
   */
  endPage?: number;
  /**
   * Send an `Idempotency-Key` so a retry after a timeout or network drop replays
   * the first response instead of consuming another unit of the daily cap. Defaults to `true`.
   */
  idempotency?: boolean;
  /**
   * Pin your own `Idempotency-Key` header. Wins over `idempotency`.
   */
  idempotencyKey?: string;
}

export interface AssessInput {
  /**
   * The claim to check. If it contains several atomic claims, each is
   * verdicted separately. A document is `text` (see `extract`); a claim is
   * `claim`.
   */
  claim?: string;
  /** Accepted alias for `claim`; `claim` wins if both are given. */
  text?: string;
  /**
   * A list of claims — up to 20 per call — assessed in one trip. Exactly
   * one `AssessClaim` comes back per item, in this order. Mutually
   * exclusive with `claim` / `text`: giving both throws before any request
   * is made. A compound item is assessed on its main claim and lists the
   * rest in `identified_claims`; an item without a verdict is an
   * in-position `verdict: "Error"` row (free) with `error_code` and `hint`.
   */
  claims?: string[];
  /**
   * Output language (ISO 639-1), or `"auto"` for the language of the
   * submitted text. See `VerifyInput.language`. With a `claims` list,
   * `"auto"` chooses one language for the whole request (the language most
   * items agree on, else English); name a code for a list in mixed languages.
   */
  language?: string;
  /**
   * Also write `suggested_rewrite` on each row: the claim with its wrong part
   * corrected, for a claim the check found `"False"` or `"Mostly False"` with
   * high confidence. Both forms, per row, no extra credit. Not itself
   * verified: review it, or run it through `verify`, before using it. Sent
   * as `suggest_rewrite` only when `true`.
   */
  suggestRewrite?: boolean;
  /**
   * Send an `Idempotency-Key` so a retry after a network drop replays the
   * first response instead of running — and paying for — the call twice.
   * Defaults to `true`, generating a random key per invocation that is reused
   * across this client's own retries. Set `false` to send none.
   */
  idempotency?: boolean;
  /**
   * Pin the `Idempotency-Key` yourself, so a retry from a different process
   * replays too. Wins over `idempotency`.
   */
  idempotencyKey?: string;
  /**
   * Per-call HTTP timeout. When omitted, both forms wait at least 100s rather
   * than the client's default: the server finds the claims and runs a
   * 3-model panel inside one request (typically ~15s; a long text can take
   * up to 90s).
   * @deprecated Pass it in the options argument: `assess(input, { timeoutMs })`.
   * Still honoured; the options argument wins when both are given.
   */
  timeoutMs?: number;
}

export interface SelectInput {
  /**
   * One or more claims chosen from a multi_claim interrupt.
   * Each must match a claim that was offered in the prior status response.
   * Each selected claim fans out into its own pipeline.
   */
  claims?: string[];
  /** Accepted alias for `claims`; `claims` wins if both are given. */
  texts?: string[];
  /**
   * Send an `Idempotency-Key` so a retry after a network drop or a client
   * timeout replays the first response instead of running the call twice.
   * Defaults to `true`, generating a random key per invocation that is reused
   * across this client's own retries. Set `false` to send none.
   */
  idempotency?: boolean;
  /**
   * Pin the `Idempotency-Key` yourself, so a retry from a different process
   * replays too. Wins over `idempotency`.
   */
  idempotencyKey?: string;
}

/**
 * Called once per poll while a verification is still running.
 *
 * It takes the `taskId` as well as the progress because the batch helper
 * round-robins several ids in one loop — without it a callback cannot tell
 * the caller which claim moved. A throw inside it is swallowed and never
 * breaks the poll.
 */
export type OnProgress = (taskId: string, progress: Progress) => void;

export interface VerifyAndWaitInput extends VerifyInput {
  /**
   * Deadline for polling to a terminal state. Default 300s.
   * @deprecated Pass it in the second argument: `verifyAndWait(input, { timeoutMs })`.
   * Still honoured; the second argument wins when both are given.
   */
  timeoutMs?: number;
  /**
   * See {@link OnProgress}. The only way to see the stage during the ~90s wait.
   * @deprecated Pass it in the second argument: `verifyAndWait(input, { onProgress })`.
   * Still honoured; the second argument wins when both are given.
   */
  onProgress?: OnProgress;
}

export interface VerifyBatchAndWaitInput extends VerifyBatchInput {
  /**
   * Overall deadline for polling every item to a terminal state. Default 300s.
   * @deprecated Pass it in the second argument: `verifyBatchAndWait(input, { timeoutMs })`.
   * Still honoured; the second argument wins when both are given.
   */
  timeoutMs?: number;
  /**
   * See {@link OnProgress}. Fires per still-running item per round.
   * @deprecated Pass it in the second argument: `verifyBatchAndWait(input, { onProgress })`.
   * Still honoured; the second argument wins when both are given.
   */
  onProgress?: OnProgress;
}

/**
 * Per-call request options, taken by every method (in its options argument,
 * or merged into the options object it already takes).
 *
 * Precedence, per field: the call's value, then a value the input still
 * carries (`timeoutMs` on `extract` / `assess`, deprecated), then the
 * `withOptions` copy's, then the client's, then the defaults. Headers merge;
 * the others replace.
 */
export interface RequestOptions {
  /**
   * Stops the call: every request it makes, every retry sleep and every
   * poll. The call then throws `LenzAbortError`. Nothing is cancelled on the
   * server, unless a wait was called with `cancelOnAbort: true`.
   * `AbortSignal.timeout(ms)` bounds a whole call, retries included.
   */
  signal?: AbortSignal;
  /**
   * The timeout of ONE HTTP attempt, in ms (a finite number above 0): a
   * retried request gets it again for each attempt. On `extract` / `assess`
   * it replaces the 150 s / 100 s floor, even below it. On the waits
   * (`wait`, `*AndWait`) `timeoutMs` stays the wait's whole budget; set the
   * attempt timeout of their requests with `withOptions({ timeoutMs })`.
   */
  timeoutMs?: number;
  /** How many times a failed request is retried (a whole number, 0 or more). */
  maxRetries?: number;
  /**
   * Extra request headers. Merged without regard to case over the
   * `withOptions` copy's; `null` removes one the copy set, `undefined` is
   * ignored. `X-Lenz-API-Version`, `Idempotency-Key` (use `idempotencyKey`),
   * `Authorization` (use `apiKey`), `Content-Type`, `Content-Length`, `Host`
   * and `Transfer-Encoding` are refused.
   */
  headers?: Record<string, string | null | undefined>;
}

/** The options of `getStatus`: the request options, plus the waits' deadline. */
export interface GetStatusOptions extends RequestOptions {
  /**
   * Absolute `Date.now()` bound for the call: each attempt's timeout is cut
   * to what is left, and a retry that would pass it is not taken. Set by the
   * waits, which poll through `getStatus`.
   */
  deadlineAt?: number;
}

/** Options for `wait()`, `verifyAndWait()` and `verifyBatchAndWait()`. */
export interface WaitOptions {
  /**
   * Deadline before raising `LenzTimeoutError` (a batch marks its unfinished
   * items `timeout` instead). Default 300s. `verifyAndWait` and
   * `verifyBatchAndWait` start it after the submit. `0` or less polls once.
   * The wait's whole budget, not one request's timeout (see
   * {@link RequestOptions.timeoutMs}).
   */
  timeoutMs?: number;
  /** See {@link OnProgress}. Fires per still-running item per poll. */
  onProgress?: OnProgress;
  /** See {@link RequestOptions.signal}: stops the submit, every poll and every sleep. */
  signal?: AbortSignal;
  /** See {@link RequestOptions.headers}: sent on every request of the call. */
  headers?: Record<string, string | null | undefined>;
  /**
   * Cancel the run on the server when `signal` fires after the run was
   * accepted (default `false`: an abort only stops waiting, and the run goes
   * on and is charged if it completes). With `true`, the call sends the
   * matching cancel once (`cancel` for each task not yet seen to end; a batch
   * sends them concurrently), one best-effort attempt within 5 s in all,
   * then throws the same `LenzAbortError` as without it. A cancelled
   * verification is not charged; one that completed first is billed as a
   * completed run. A
   * cancel that fails, or that finds the run already ended, is reported to
   * the client's `logger.warn` (with the id only) and never thrown. An abort
   * during the submit cancels nothing (resend with the error's
   * `idempotencyKey`), and the wait's own `timeoutMs` running out is not an
   * abort: it never cancels. `AbortSignal.timeout(ms)` passed as `signal` is
   * an abort. Per call only: `withOptions` does not take it.
   */
  cancelOnAbort?: boolean;
}

/**
 * Options for `verifyAndWait()` and `verifyBatchAndWait()`: the wait options,
 * plus the submit's retries.
 */
export interface VerifyAndWaitOptions extends WaitOptions {
  /**
   * Retries of the submit (a whole number, 0 or more). The polls keep the
   * client's.
   */
  maxRetries?: number;
}

// ── Review (`POST /review`, `GET /reviews/{review_id}`) ──

/** The five verdict labels a check can return. */
export type VerdictLabel = "True" | "Mostly True" | "Mixed" | "Mostly False" | "False";

/** A confidence band. */
export type ConfidenceBand = "low" | "medium" | "high";

/**
 * A verdict as read on an assess row or a review's assessment: one of the
 * five labels, `"No Public Record"` (a completed assessment that found no
 * public record that would show the claim: a `confidence` of `"medium"` or
 * `"low"`, never `"high"`, and no score), or `"Error"` on a failed assess row
 * (deprecated: read `status`). Fields typed with it also take any other string
 * (`Verdict | (string & {})`), so a value a later API adds still reads.
 */
export type Verdict = VerificationVerdict | "Error";

/**
 * A verification's verdict: one of the five labels, or `"No Public Record"`, a
 * completed check whose sources do not settle the claim (that does not make
 * it false). Such a check has `lenz_score: null` and a `confidence` band
 * string, and is an issue in a review (with no suggested edit). `VerdictLabel` is
 * unchanged: it
 * stays the five labels an assessment, a filter or a review rule names.
 */
export type VerificationVerdict = VerdictLabel | "No Public Record";

/** A confidence as read on a verification or an assess row (same as `ConfidenceBand`). */
export type Confidence = ConfidenceBand;

/** Legacy `/verify` depth: `"standard"` or `"low"` (1 check either way; `"low"` runs fewer search queries). */
export type Depth = "standard" | "low";

/** Which verifier produced a {@link Finding}. */
export type VerifierKind = "fact" | "citation" | "math" | "visual" | "logic" | "reference";

/** Lifecycle status of an individual {@link Finding}. */
export type FindingStatus = "completed" | "failed";

/** Verdict label for `fact`, `math`, `visual`, `logic`, and `reference` findings. */
export type AccuracyVerdict =
  | "Accurate"
  | "Mostly accurate"
  | "Mixed"
  | "Mostly inaccurate"
  | "Inaccurate"
  | "No Public Record";

/** Verdict label for `citation` findings. */
export type CitationVerdict =
  | "Supported"
  | "Partly supported"
  | "Contradicted"
  | "Unsupported"
  | "Not checked";

/** Verdict label on a unified {@link Finding}. */
export type FindingVerdict = AccuracyVerdict | CitationVerdict;

/**
 * Where a review stands. `running` is the canonical in-progress status on API
 * `2026-10-11` (`assessing` and `verifying` are kept for legacy `2026-05-13`
 * responses); `completed`, `failed` and `cancelled` are terminal (`cancelled`:
 * it was stopped elsewhere; the original API shape says `failed` with failure
 * class `cancelled`).
 */
export type ReviewStatus =
  | "queued"
  | "running"
  | "assessing"
  | "verifying"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * The one field to branch on once a review is terminal (`null` before):
 *
 * - `clean` — every selected claim was assessed, none is an issue, and every
 *   planned verification completed. It covers the claims the review selected,
 *   at the depth the policy chose.
 * - `issues_found` — at least one claim's final verdict is `False`,
 *   `Mostly False` or `Mixed`, or a completed verification read
 *   `"No Public Record"` (an issue too, with no suggested edit).
 * - `incomplete` — an assessment or a planned verification failed.
 * - `unchecked` — the review failed before assessing anything (no claim in
 *   the draft, not enough credits, an outage, an unreadable input).
 *
 * On a review that asked for the citation check, a citation issue makes it
 * `issues_found` too (`issues` may then be empty: the rows are in
 * `citation_issues`), and a failed citation check makes it `incomplete`.
 */
export type ReviewOutcome = "clean" | "issues_found" | "incomplete" | "unchecked";

/**
 * Why a claim did or did not escalate to full verification. `not_selected`: no rule
 * matched. `planned`: full verification was planned. `cap`: a rule matched but
 * `maxVerifications` was reached. `credits`: the balance ran out.
 * `account_cap`: the account's allowance of running verifications was reached.
 */
export type EscalationDisposition =
  | "not_selected"
  | "planned"
  | "cap"
  | "credits"
  | "account_cap"
  | (string & NonNullable<unknown>);

/** The escalation policy as the review resolved it (defaults filled in). */
export interface EscalationPolicy extends RawBody {
  /** Assessment verdicts that escalate to full verification. The default list includes `"No Public Record"`. */
  verdicts: VerificationVerdict[];
  confidence: ConfidenceBand[];
  max_verifications: number;
  max_assessments: number;
  /** @deprecated No-op retained for 4.x compatibility. Always "standard" when omitted by the server. */
  depth: "standard" | "low";
  /** How many of the draft's statements and citations to check (`>= 0`; `null` when uncapped). */
  max_checks?: number | null;
  /**
   * How many of the draft's citations the review checks; `0` (or `null` from
   * an older server) when it checks none.
   */
  max_citations: number | null;
  /** Whether the review computes suggested edits (`false` from an older server). */
  suggest_edits: boolean;
}

/** Why a claim did or did not escalate to full verification. */
export interface Escalation extends RawBody {
  /**
   * Which rules matched: `verdict`, `confidence`, both, or none. When
   * `suppliedSources` are provided, claims contradicted by a supplied source
   * also include `"verdict"`.
   */
  matched_rules: Array<"verdict" | "confidence">;
  disposition: EscalationDisposition;
}

/** The failure block `GET /verify/status` answers a failed task with. */
export interface ReviewFailureBlock extends RawBody {
  /**
   * The specific cause. On a failed `/verify` run, in API version
   * `2026-10-11`, exactly `no_checkable_claim` | `upstream_unavailable` |
   * `internal` | `cancelled`: no step name, the sentence in `detail` keeps
   * the specific cause. Elsewhere (a review row, an `/assess` row) an open
   * set, e.g. `insufficient_credits`, `assessment_failed`, `timeout`; `null`
   * when the API has no specific cause to name.
   */
  code?: string | null;
  /** One sentence on what went wrong; `null` when the server sent none. */
  detail?: string | null;
  /**
   * @deprecated Read `code`. The same cause in its original words
   * (`no_claim` / `not_a_claim` where `code` says `no_checkable_claim`).
   */
  failure_reason: string | null;
  failure_class: FailureClass;
  /** Resubmitting the same input can succeed. */
  retryable: boolean;
  /** One sentence on what to do next. */
  hint: string | null;
  /**
   * A page on the failure. The API can send `null` here (a review row's
   * failure with no page); not in this type, which 2.x code reads as a
   * string: check it before use.
   */
  docs_url: string;
}

export interface ReviewAssessmentCounts extends RawBody {
  completed: number;
  failed: number;
}

export interface ReviewVerificationCounts extends RawBody {
  planned: number;
  completed: number;
  failed: number;
}

/**
 * Three disjoint counts over the citation rows. `checked`: a finding other
 * than `unchecked`. `unchecked`: could not be checked, for a reason of the
 * page or the draft. `failed`: no finding, for a reason of ours. A row still
 * running is in none of the three.
 */
export interface ReviewCitationCheckCounts extends RawBody {
  checked: number;
  unchecked: number;
  failed: number;
}

/**
 * Counters are `null` until their denominator is known. The `citation*`
 * counts are `null` (`citation_issues` 0) on a review that did not ask for
 * the citation check.
 */
export interface ReviewSummary extends RawBody {
  /** Claims this review works on; `null` until the draft is read. */
  claims_selected: number | null;
  /** Claims found in the draft; `null` until the draft is read. */
  claims_found?: number | null;
  /** The resolved `maxAssessments`. */
  claim_limit: number;
  /** More than `claim_limit` claims were found: `more_claims` lists the rest. */
  claim_limit_exceeded?: boolean | null;
  /**
   * @deprecated Read `claim_limit_exceeded`. The draft held at least
   * `claim_limit` claims, so more MAY exist.
   */
  claim_limit_reached: boolean | null;
  /** The text was cut at 50,000 characters. */
  input_truncated: boolean;
  assessments: ReviewAssessmentCounts | null;
  verifications: ReviewVerificationCounts | null;
  /** `issues.length`. */
  issues: number;
  /** Citations with a URL or a DOI in the draft (exact; each use counts). */
  citations_found: number | null;
  /** How many of them the review checks: the first, in the draft's order. */
  citations_selected: number | null;
  /** The resolved `maxCitations`. */
  citation_limit: number | null;
  /** `citations_found` is over `citation_limit`: `more_citations` lists the rest. */
  citation_limit_exceeded?: boolean | null;
  /** @deprecated Read `citation_limit_exceeded`; the same value. */
  citation_limit_reached: boolean | null;
  citation_checks: ReviewCitationCheckCounts | null;
  /** `citation_issues.length`. */
  citation_issues: number;
  /**
   * Why the citation check was asked for and did not run: `url_input` (the
   * draft was one URL), `insufficient_credits` or `switched_off`.
   */
  citations_skipped:
    | "url_input"
    | "insufficient_credits"
    | "switched_off"
    | (string & NonNullable<unknown>)
    | null;
}

export interface ReviewCredits extends RawBody {
  /**
   * Net credits this review cost the account, its citation checks included.
   * Authoritative once no verification or citation check is running; read it
   * at `completed`.
   */
  charged: number;
}

/** The one answer to read for a claim: a completed verification overrides the assessment. */
export interface ReviewResult extends RawBody {
  /** `"No Public Record"` from a completed check is an issue. */
  verdict: VerificationVerdict | "Error";
  confidence: ConfidenceBand | null;
  source: "assessment" | "verification";
  /** The verdict is `False`, `Mostly False`, `Mixed` or `"No Public Record"`. */
  is_issue: boolean;
}

/** The initial assessment (`/assess`) on one claim. */
export interface ReviewAssessment extends RawBody {
  status: "pending" | "running" | "completed" | "failed";
  /** `"No Public Record"`: no score, `confidence` `"medium"` or `"low"`. */
  verdict: VerificationVerdict | "Error" | null;
  confidence: ConfidenceBand | null;
  /** A reviewer's reasoning for the verdict, not sourced evidence. */
  rationale: string | null;
  /** @deprecated Always null. Kept so code that reads it keeps working. */
  dissent: string | null;
  /**
   * The pages consulted for the assessment, as on an `/assess` row
   * (`AssessClaim.searched_pages`). `[]` when there is nothing to show, and
   * on a body from an API that predates the field (read with the default
   * `legacyAliases`; as sent, it may be absent).
   */
  searched_pages?: SearchedPage[];
  /** Set when the assessment served an existing verification verdict. */
  verification_url: string | null;
  /**
   * @deprecated Read `failure.code`. On a failed assessment, as on `/assess`
   * rows (`no_claim` where `failure.code` says `no_checkable_claim`).
   */
  error_code: string | null;
  /** Other claims found in this item that were not assessed; `[]` when none. */
  more_claims?: string[];
  /** @deprecated Read `more_claims`; the same list. */
  identified_claims: string[];
  /**
   * One sentence on what to send next (a compound item); else `null`.
   *
   * @deprecated Read `failure.hint`. Computed from it when the server sends
   * only `failure`; a row with a verdict then reads the compound-item sentence or `null`.
   */
  hint: string | null;
  /**
   * With `suggestEdits: true`: the claim with its wrong part corrected, from
   * the assessment's reasoning, when it found the claim `"False"` or
   * `"Mostly False"` with high confidence. `null` otherwise, and on a body
   * from an API that predates the field. Not itself verified: review it, or
   * run it through `verify`, before using it.
   */
  suggested_rewrite: string | null;
  failure: ReviewFailureBlock | null;
}

/** The full verification (`/verify`) on one claim. */
export interface ReviewVerification extends RawBody {
  status: "processing" | "completed" | "failed";
  /**
   * `purged` once the verification was deleted or removed under the
   * account's retention period: the verdict and ids stay, every text field
   * and both URLs are `null`.
   */
  content_status: "available" | "purged";
  verification_id: string | null;
  task_id: string | null;
  claim: string | null;
  language: string | null;
  /** EFFECTIVE: a same-account cache hit keeps its own visibility. */
  visibility: string | null;
  /** EFFECTIVE: a cache hit may serve `standard` for a `low` request. */
  depth: string | null;
  /** `"No Public Record"` when the verification found no public record; `lenz_score` is then `null`. */
  verdict: VerificationVerdict | null;
  confidence: ConfidenceBand | null;
  lenz_score: number | null;
  key_finding: string | null;
  executive_summary: string | null;
  suggested_rewrite: string | null;
  warnings: string[];
  created_at: string | null;
  /** When the verification finished. */
  completed_at?: string | null;
  /** @deprecated Read `completed_at`. See `Verification.modified_at`. */
  modified_at: string | null;
  /** `GET /verifications/{id}`: the sources. */
  verification_url: string | null;
  /** The verification's page on lenz.io. */
  url: string | null;
  failure: ReviewFailureBlock | null;
  /** Compact summary of how the verification reached its verdict, or `null` when unavailable. */
  trace?: VerificationTrace | null;
}

/**
 * One replacement in the draft: the span `start`..`end` of the `text` you
 * sent (Unicode code points, `end` exclusive, as in {@link Position}), `text`
 * exactly that slice, and `replacement` what takes its place (`""` deletes
 * it). `position` is the index of the claim row's `positions` entry the edit
 * sits in, for grouping by passage.
 *
 * Compare `text` with your draft before you apply an edit, so a draft that
 * changed since is never edited in the wrong place.
 */
export interface SuggestedEdit extends RawBody {
  position: number;
  start: number;
  end: number;
  text: string;
  replacement: string;
}

/**
 * The smallest edits to the draft that make it say what the claim's
 * `suggested_rewrite` says (the verification's, or the assessment's on a
 * claim that stayed on the initial verdict), in the draft's own language
 * (`review({ suggestEdits: true })`). `status` is `"pending"` while they are
 * computed (`edits` is `null`; keep polling) and `"completed"` once settled,
 * which includes settling on none (`edits` is `[]`: no edit could be made
 * safely, or it could not be computed). Not themselves verified:
 * review them before you publish.
 */
export interface SuggestedEdits extends RawBody {
  status: "pending" | "completed";
  edits: SuggestedEdit[] | null;
}

/** One claim of the draft, in the order the draft's claims were read. */
export interface ReviewClaim extends RawBody {
  index: number;
  /** The claim as Lenz states it. */
  claim: string | null;
  /**
   * Every place the draft makes this claim, in text order: at most 10.
   * `start` / `end` are Unicode code points of `text` as you sent it,
   * half-open, the same shape as a citation's `position` — see
   * {@link Position} for slicing by code point. `text` is the passage. For a
   * URL draft `start` / `end` are `null` and `text` carries the passage.
   *
   * `null` when the claim could not be located, or once a zero-retention
   * draft is gone. A body from an API that predates the field reads as
   * `null` too.
   */
  positions: Position[] | null;
  /** `null` while the assessment runs, and on a failed one. */
  result: ReviewResult | null;
  assessment: ReviewAssessment;
  /** `null` on a failed assessment. */
  escalation: Escalation | null;
  /** `null` unless a verification was planned. */
  verification: ReviewVerification | null;
  /**
   * The claim's suggested edits to the draft (`review({ suggestEdits: true })`).
   * `null` when not asked, when the claim got no suggested rewrite from a
   * completed verification or its assessment, when its passage is not in a supported language or could not be
   * placed, once a zero-retention draft is gone, and from an API that
   * predates the field.
   */
  suggested_edits: SuggestedEdits | null;
}

/**
 * A claim whose final verdict is `False`, `Mostly False`, `Mixed` or (a
 * completed check) `"No Public Record"`. Until
 * the review is `completed` the list can still change.
 */
export interface ReviewIssue extends RawBody {
  claim_index: number;
  claim: string | null;
  /** The verification's reading of the claim, when it differs from `claim`. */
  verified_claim: string | null;
  /** `"No Public Record"` is an issue too; it has no `suggested_rewrite`. */
  verdict: VerificationVerdict;
  confidence: ConfidenceBand | null;
  /** Which check the verdict comes from. */
  source: "assessment" | "verification";
  /** `null` on a quick-only row. */
  verification_id: string | null;
  verification_status: "processing" | "completed" | "failed" | null;
  verification_url: string | null;
  url: string | null;
  /** Why the row did or did not escalate to full verification. */
  escalation: Escalation | null;
  /** Set on a verified row. */
  key_finding: string | null;
  /** The assessment's reasoning; may be `null`. */
  rationale: string | null;
  /**
   * The claim rewritten to fit what the check found: the verification's when
   * the claim has one, otherwise, when the review asked for suggested edits,
   * the assessment's (for a claim found `"False"` or `"Mostly False"` with
   * high confidence); `source` says which check it came from. `null` when
   * neither suggested one.
   *
   * A suggestion, not itself verified: review it or run it through /verify
   * before you use it.
   */
  suggested_rewrite: string | null;
  /** The verification's failure, when it failed. */
  failure: ReviewFailureBlock | null;
  /** A copy of its claim row's `suggested_edits`. */
  suggested_edits: SuggestedEdits | null;
}

/** A claim outside the issue set whose work failed. */
export interface ReviewFailure extends RawBody {
  claim_index: number;
  claim: string | null;
  stage: "assessment" | "verification";
  failure: ReviewFailureBlock | null;
}

/**
 * What a citation check found, most serious first. The first seven are
 * issues; `supported` and `unchecked` are not.
 */
export type ReviewCitationFinding =
  | "doi_not_found"
  | "page_not_found"
  | "contradicted"
  | "quote_not_in_source"
  | "not_in_source"
  | "partly_supported"
  | "metadata_mismatch"
  | "supported"
  | "unchecked";

/** Which check a citation's finding came from. */
export type ReviewCitationSource = "doi" | "page" | "support" | "quote" | "metadata";

/**
 * Why a citation's finding is `unchecked`. An open set: a value this version
 * does not list can arrive.
 */
export type ReviewCitationUncheckedReason =
  | "no_text"
  | "partial_text"
  | "login_required"
  | "blocked"
  | "unsupported_site"
  | "no_statement"
  | "invalid_url"
  | "other_version"
  | "inconclusive"
  | "ambiguous_reference"
  | (string & NonNullable<unknown>);

/** The one answer to read for a citation, derived from its `check`. */
export interface ReviewCitationResult extends RawBody {
  finding: ReviewCitationFinding;
  /** `null` on `unchecked`. */
  source: ReviewCitationSource | null;
  /** The row is in `citation_issues`. */
  is_issue: boolean;
}

/** A DOI's record in the registry. */
export interface ReviewCitationRecord extends RawBody {
  title: string | null;
  authors: string[];
  year: number | null;
  journal: string | null;
}

/** One way the reference differs from the registry's record. */
export interface ReviewCitationDifference extends RawBody {
  field: "title" | "authors" | "year" | "journal";
  cited: string | null;
  registered: string | null;
}

/** A citation's check. `status` is progress, as on `assessment`. */
export interface ReviewCitationCheck extends RawBody {
  status: "pending" | "running" | "completed" | "failed";
  /** What reading the source gave. */
  page_read: "full" | "partial" | "not_found" | "none" | null;
  page_title: string | null;
  page_published_date: string | null;
  page_language: string | null;
  /** Where the text was actually read from (after redirects, or a free copy of a paper). */
  source_url: string | null;
  /** For a DOI: which version of the paper was read. */
  source_version: "published" | "accepted" | "submitted" | null;
  support: "supported" | "partly_supported" | "contradicted" | "not_in_source" | "unchecked" | null;
  /** The verified passage of the source the support answer rests on. */
  snippet: string | null;
  /** A reviewer's note: reasoning, not a checked source. */
  rationale: string | null;
  /** `null` when the draft quoted nothing from this source. */
  quote: "matched" | "not_in_source" | "unchecked" | null;
  /** The quoted excerpt the quote check did not find; `null` unless `quote` is `not_in_source`. */
  missing_quote: string | null;
  /** `null` with no DOI, or when the registry did not answer. */
  doi_registered: boolean | null;
  /** `null` with no DOI. */
  metadata: "consistent" | "mismatch" | "unchecked" | null;
  metadata_differences: ReviewCitationDifference[];
  registered: ReviewCitationRecord | null;
  unchecked_reason: ReviewCitationUncheckedReason | null;
  /** One sentence on what to do next, on an `unchecked` row. */
  hint: string | null;
  failure: ReviewFailureBlock | null;
}

/**
 * One citation of the draft (a URL or a DOI where the draft uses it), in the
 * draft's order.
 */
export interface ReviewCitation extends RawBody {
  index: number;
  /** The citation as the draft writes it. */
  reference: string | null;
  cited_url: string | null;
  /** The DOI, normalised. */
  doi: string | null;
  /** The draft's sentence the citation is attached to, link syntax reduced to its words. */
  statement: string | null;
  /** The words the draft quotes from this source; `[]` when none. */
  quotes: string[];
  /** Where `statement` sits in the text as sent, link syntax included (`text` is `null`). */
  position: Position | null;
  /** `null` until the check has ended, and on a failed row with nothing established. */
  result: ReviewCitationResult | null;
  check: ReviewCitationCheck;
}

/**
 * A citation whose finding is an issue; most serious first, then in the
 * draft's order. `snippet` and `rationale` are set only when `source` is
 * `support`.
 */
export interface ReviewCitationIssue extends RawBody {
  citation_index: number;
  reference: string | null;
  cited_url: string | null;
  doi: string | null;
  statement: string | null;
  quotes: string[];
  /** Where `statement` sits in the text as sent, link syntax included (`text` is `null`). */
  position: Position | null;
  finding: Exclude<ReviewCitationFinding, "supported" | "unchecked">;
  source: ReviewCitationSource;
  snippet: string | null;
  rationale: string | null;
  /** On `quote_not_in_source`: the quoted excerpt that was not found. */
  missing_quote: string | null;
  metadata_differences: ReviewCitationDifference[];
  page_title: string | null;
  /** Set when another part of the check failed after the finding was established. */
  failure: ReviewFailureBlock | null;
}

/**
 * A citation found in the draft past the ones this review checked: found but
 * not checked. Send it in a later request to check it.
 */
export interface ReviewMoreCitation extends RawBody {
  index: number;
  reference: string | null;
  cited_url: string | null;
  doi: string | null;
  /** The draft's sentence around the citation. */
  sentence: string;
  /** Where `statement` sits in the text as sent, link syntax included (`text` is `null`). */
  position: Position | null;
}

/** A citation whose check failed with nothing established. */
export interface ReviewCitationFailure extends RawBody {
  citation_index: number;
  reference: string | null;
  cited_url: string | null;
  doi: string | null;
  failure: ReviewFailureBlock | null;
}

/** Alias for {@link ReviewCitationRecord} used in `CitationRegistry`. */
export type ReviewRegistered = ReviewCitationRecord;

/** Alias for {@link ReviewCitationDifference} used in `CitationRegistry`. */
export type ReviewMetadataDifference = ReviewCitationDifference;

/** Alias for {@link ReviewFailureBlock} used in `Finding` and `CheckResult`. */
export type Failure = ReviewFailureBlock;

/** One minimal span replacement in the draft (`start`..`end` in Unicode code points of `text` as sent). */
export interface SuggestedEditItem extends RawBody {
  start: number;
  end: number;
  text: string;
  replacement: string;
}

/** Suggested fix for an issue: a corrected standalone statement (`rewrite`) and minimal span replacements (`edits`). */
export interface Suggestion extends RawBody {
  rewrite: string | null;
  edits: SuggestedEditItem[];
}

/** Fact-verifier (`verifier === "fact"`) sources, report link, and warranty status on a {@link Finding}. */
export interface FactFindingDetail extends RawBody {
  /** Web sources examined for this statement. */
  sources: TraceSource[];
  /** Number of web sources examined while researching this statement; `null` when not recorded. */
  sources_researched?: number | null;
  /** Address of the full report on lenz.io, or `null` when no full report was generated. */
  url: string | null;
  /**
   * Warranty state for YOUR account over this fact finding. Present for the
   * account that owns the check or review on a completed fact finding;
   * `null` or absent otherwise (another account reading a shared review, a
   * failed finding, or a server that predates the field). Never set on
   * `citation`, `math`, `visual`, `logic`, or `reference` findings.
   *
   * Same shape as {@link Verification.coverage}: `status` `"covered"` carries
   * a `certificate_id`; `"uncovered"` lists `reasons`.
   */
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

/** Bibliographic registry record and any differences against what the draft cited. */
export interface CitationRegistry extends RawBody {
  registered: ReviewRegistered | null;
  differences: ReviewMetadataDifference[];
}

/** Citation-verifier (`verifier === "citation"`) source and registry details on a {@link Finding}. */
export interface CitationFindingDetail extends RawBody {
  cited: CitationCited;
  source: CitationSourcePage;
  reason: string | null;
  snippet: string | null;
  missing_quote: string | null;
  registry: CitationRegistry;
  hint: string | null;
}

/** Server-classified action bucket for a {@link Finding}. */
export type FindingTriage = "fix" | "review" | "ok" | "not_checked";

/** Five-value run-level result on `/review`, `GET /reviews`, `/check`, and `/citecheck`. */
export type RunResult = "clean" | "needs_review" | "issues_found" | "incomplete" | "unchecked";

/** Counts of findings per server triage bucket on {@link Stats}. */
export interface TriageCounts extends RawBody {
  fix: number;
  review: number;
  ok: number;
  not_checked: number;
}

/** One verification finding produced by running a verifier (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) on a statement. */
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

export interface Finding extends RawBody {
  /**
   * Stable opaque identifier (`itm_...`) for this finding within its parent
   * review. Pass in `itemIds` on `client.continueReview` to retry a failed
   * item that was not charged.
   */
  item_id?: string | null;
  /** 0-based position of this finding in the returned `findings` array. */
  index: number;
  /**
   * 0-based index within the parent review for this verifier. Absent on
   * responses from servers predating the field.
   * @deprecated Use `item_id` with `client.continueReview(reviewId, { itemIds })`.
   */
  review_index?: number;
  verifier: VerifierKind;
  status: FindingStatus;
  /** Server-classified action bucket (`"fix" | "review" | "ok" | "not_checked"`). */
  triage?: FindingTriage | null;
  /**
   * @deprecated Read `triage` (or use `isFlagged(finding)`).
   */
  is_issue: boolean;
  statement: string | null;
  positions: Position[] | null;
  verdict: FindingVerdict | null;
  confidence: "low" | "medium" | "high" | null;
  rationale: string | null;
  suggestion: Suggestion | null;
  fact: FactFindingDetail | null;
  citation: CitationFindingDetail | null;
  math?: MathFindingDetail | null;
  visual?: VisualFindingDetail | null;
  failure: Failure | null;
}

interface UncheckedItemBase extends RawBody {
  /** Stable opaque identifier (`itm_...`) within the parent review. Pass in `itemIds` on `client.continueReview`. */
  item_id?: string | null;
  /**
   * 0-based index of this item for its verifier.
   * @deprecated Use `item_id` with `client.continueReview(reviewId, { itemIds })`.
   */
  index?: number | null;
  statement: string;
  citation: string | null;
  positions: Position[];
}

/**
 * One item found in the document that was not checked, because it fell past
 * `maxChecks` or the review stopped early (`ReviewEnvelope.unchecked`).
 * `verifier` is any of the six verifiers. Check every remaining item with
 * `client.continueReview(reviewId)`, or specific ones by passing their
 * `item_id` in `itemIds`.
 */
export type UncheckedItem =
  | (UncheckedItemBase & { verifier: "fact" })
  | (UncheckedItemBase & { verifier: "citation" })
  | (UncheckedItemBase & { verifier: "math" })
  | (UncheckedItemBase & { verifier: "visual" })
  | (UncheckedItemBase & { verifier: "logic" })
  | (UncheckedItemBase & { verifier: "reference" });

/**
 * Live progress snapshot of an in-flight `/review` or `/check` run.
 * `null` or absent once the run reaches a terminal status (`completed`,
 * `failed`, `cancelled`) or on older API payloads.
 */
export interface RunProgress extends RawBody {
  /** Human-readable status line for the current stage. */
  message: string;
  /** Number of work items completed so far. */
  completed: number;
  /** Total work items planned, or `null` before the total is known. */
  total: number | null;
}

/**
 * Unified run-level summary counters on `/review`, `GET /reviews`, and `/check`.
 * On `/review` and `GET /reviews`, replaces the legacy `summary` block with
 * verifier-agnostic counts.
 */
export interface Stats extends RawBody {
  /** Counts of findings per server triage bucket (`fix`, `review`, `ok`, `not_checked`). */
  triage?: TriageCounts | null;
  /** Total statements and citations completed. */
  completed?: number;
  /**
   * Total statements and citations checked.
   * @deprecated Read `completed`.
   */
  checked: number;
  /**
   * Findings flagged as issues (`is_issue === true`).
   * @deprecated Read `triage`.
   */
  issues: number;
  /** Checks that failed before reaching a verdict. */
  failed: number;
  /** Additional statements or citations found past the configured check budget. */
  unchecked: number;
  /** Distinct sources consulted during research, or `null` when unavailable. */
  sources: number | null;
  /** Distinct source domains consulted during research, or `null` when unavailable. */
  domains: number | null;
}

/**
 * Non-fatal run warning emitted on `/review` and `/check` (for example, when input
 * was truncated or a verifier was skipped).
 */
export interface RunWarning extends RawBody {
  /** Machine-readable warning code (open string set). */
  code: string;
  /** Verifier the warning applies to, or `null` for document-level warnings. */
  verifier: VerifierKind | (string & NonNullable<unknown>) | null;
  /** Human-readable explanation of the warning. */
  message: string;
}

/** Alias for {@link Finding}. */
export type ReviewFinding = Finding;

/** Lifecycle status of a review continuation run. */
export type ReviewContinuationStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** Item counters for one continuation run. They do not count the parent review's earlier items. */
export interface ReviewContinuationProgress extends RawBody {
  /** Items targeted by this run. */
  total: number;
  /** Items completed in this run. */
  completed: number;
  /** Items that failed in this run. */
  failed: number;
  /** Items still pending or running in this run. */
  remaining: number;
}

/**
 * Status and progress of one continuation run on a review
 * (`ReviewEnvelope.continuation`, {@link ReviewContinueAccepted}, and the
 * `review.continuation.*` webhooks).
 */
export interface ReviewContinuation extends RawBody {
  /** Identifier of this run. Pass as `runId` to `getReview` or `cancelReview`. */
  run_id: string;
  /** Lifecycle status of this run; the parent review's own `status` is separate. */
  status: ReviewContinuationStatus;
  /** Item counters for this run. */
  progress: ReviewContinuationProgress;
  /** Net checks billed by this run (`credits.charged`). */
  credits: ReviewCredits;
  /** Set when the run failed. */
  failure?: Failure | null;
}

/**
 * Receipt `client.continueReview` returns when a continuation run starts
 * (HTTP 202). Poll with
 * `client.getReview(review_id, { runId: continuation.run_id })`.
 */
export interface ReviewContinueAccepted extends RawBody, ResponseMeta {
  /** The parent review's id. */
  review_id: string;
  /** The run that was started. */
  continuation: ReviewContinuation;
  /** Suggested seconds between polls; `null` once terminal. */
  poll_after_seconds?: number | null;
  /**
   * `true` when a 409 `idempotency_conflict` that names the continuation run settled
   * the call (`httpStatus` 409), `false` on the 202 that accepted it.
   * Non-enumerable, like `raw`.
   */
  readonly settledByConflict?: boolean;
}

/**
 * Return value of `client.continueReview`: full {@link ReviewFull} (HTTP 200)
 * when nothing eligible remains, or {@link ReviewContinueAccepted} (HTTP 202)
 * when a continuation run starts. Narrow with `"findings" in res`.
 */
export type ReviewContinueResult = ReviewContinueAccepted | ReviewFull;

/** Options for `client.continueReview(reviewId, options?)` (`POST /api/v1/reviews/{review_id}/continue`). */
export interface ContinueReviewOptions extends RequestOptions {
  /**
   * `item_id` values (`itm_...`, up to 200) to run, from `review.unchecked` or
   * from failed `review.findings` that were not charged. Cannot be combined
   * with `verifiers`.
   */
  itemIds?: readonly string[];
  /** Snake_case alias for `itemIds`. */
  item_ids?: readonly string[];
  /**
   * Subset of verifiers to continue (`"fact"`, `"citation"`, `"math"`,
   * `"visual"`, `"logic"`, `"reference"`). Cannot be combined with `itemIds`.
   */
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
  /** Deadline for the wait in milliseconds. Default 600,000 ms (10 min). The continuation keeps running past it. */
  timeoutMs?: number;
  /** Called with the review on every poll whose body changed. */
  onUpdate?: (review: ReviewFull) => void;
  /**
   * Cancel this continuation on the server when `signal` fires after it was
   * accepted (default `false`). Sends `cancelReview` with the continuation's
   * `runId`, so the parent review and any newer continuation are left alone.
   */
  cancelOnAbort?: boolean;
}

/** Options for `client.cancelReview(reviewId, options?)`. */
export interface CancelReviewOptions extends RequestOptions {
  /**
   * Cancel only this run: the review's own id, or a continuation's `run_id`.
   * A delayed retry then never stops a newer continuation.
   */
  runId?: string;
  /** Snake_case alias for `runId`. */
  run_id?: string;
}

/** Wire payload for `review.continuation.completed` / `review.continuation.failed` / `review.continuation.cancelled` webhooks. */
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

/** What both views of a review share. */
export interface ReviewEnvelope extends RawBody, ResponseMeta {
  review_id: string;
  view: "full" | "issues";
  status: ReviewStatus;
  /** `null` until terminal. Five-value run result: `clean`, `needs_review`, `issues_found`, `incomplete`, or `unchecked`. */
  result?: RunResult | null;
  /**
   * `null` until terminal.
   * @deprecated Read `result`.
   */
  outcome: ReviewOutcome | null;
  created_at: string;
  completed_at: string | null;
  /** The output language, resolved (`""` reads as English). */
  language: string;
  policy: EscalationPolicy;
  /**
   * @deprecated Read `stats`, `warnings`, and `unchecked`.
   */
  summary: ReviewSummary;
  /** Live progress while the review is running; `null` once terminal. */
  progress?: RunProgress | null;
  /** Unified run-level counters across all verifiers. */
  stats?: Stats | null;
  /** Non-fatal warnings recorded during the review. */
  warnings?: RunWarning[];
  credits: ReviewCredits;
  /** How long to wait before polling again; `null` once terminal. */
  poll_after_seconds: number | null;
  /**
   * Unified findings across all verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`).
   * In `view="full"`, every checked finding in review order; in `view="issues"`, only
   * findings that need attention (`is_issue: true` ordered by severity, followed by failed findings).
   */
  findings: Finding[];
  /**
   * Ordered by severity, then confidence, then position.
   * @deprecated Read `findings` (filtered by `is_issue: true` or `view: "issues"`).
   */
  issues: ReviewIssue[];
  /**
   * @deprecated Read `findings` (`status === "failed"` or `failure !== null`).
   */
  failures: ReviewFailure[];
  /**
   * Citations whose finding is an issue; `[]` when the check was not asked for.
   * @deprecated Read `findings` (`verifier === "citation"` and `is_issue === true`).
   */
  citation_issues: ReviewCitationIssue[];
  /**
   * Citations whose check failed with nothing established; `[]` when not asked for.
   * @deprecated Read `findings` (`verifier === "citation"` and `status === "failed"`).
   */
  citation_failures: ReviewCitationFailure[];
  /**
   * Statements, citations, and figures found past the selected budget (`maxChecks` / `maxCitations`),
   * in document order. Send any checkable item (`fact` or `citation`) to
   * `client.check({ reviewId, items: [item] })` (or `{ reviewIndex: item.index }`) to check it.
   * `null` until the draft is read.
   */
  unchecked?: UncheckedItem[] | null;
  /**
   * Claims found past `maxAssessments`, in the draft's order: found but not
   * checked. `null` until the draft is read, `[]` when there are none.
   * @deprecated Read `unchecked`.
   */
  more_claims: string[] | null;
  /**
   * Where the draft makes each of `more_claims`: one `{claim, positions}`
   * entry per string, same order (see {@link ReviewClaim.positions}; an
   * entry's `positions` is `null` when that claim could not be placed).
   * `null` until the draft is read. A body from an API that predates the
   * field reads as `null` too.
   * @deprecated Read `unchecked`.
   */
  more_claim_locations: ClaimLocation[] | null;
  /**
   * Citations found past the ones checked (up to 100): found but not checked.
   * `null` until the draft is read, `[]` when there are none.
   * @deprecated Read `unchecked`.
   */
  more_citations: ReviewMoreCitation[] | null;
  /**
   * The active or most recent continuation run, or the one selected with
   * `getReview(reviewId, { runId })`. `null` when the review has not been
   * continued.
   */
  continuation?: ReviewContinuation | null;
  /**
   * Enabled verifiers whose discovery stage did not finish before the review
   * stopped. `client.continueReview(reviewId)` resumes discovery for them.
   */
  pending_verifiers?: VerifierKind[];
  /** On `failed`, why. */
  failure: ReviewFailureBlock | null;
}

/** `GET /reviews/{id}`: every finding, claim, and citation, with the issues and failures. */
export interface ReviewFull extends ReviewEnvelope {
  view: "full";
  /**
   * @deprecated Read `findings`.
   */
  claims: ReviewClaim[];
  /**
   * Every checked citation; `[]` when the check was not asked for.
   * @deprecated Read `findings`.
   */
  citations: ReviewCitation[];
}

/** `GET /reviews/{id}?view=issues`: the envelope without `claims`. */
export interface ReviewIssues extends ReviewEnvelope {
  view: "issues";
}

/** One item in `GET /reviews` (`listReviews` / `listAllReviews`). */
export interface ReviewListItem extends RawBody {
  review_id: string;
  status: ReviewStatus;
  /** `null` until terminal. Five-value run result. */
  result?: RunResult | null;
  /**
   * @deprecated Read `result`.
   */
  outcome: ReviewOutcome | null;
  created_at: string;
  completed_at: string | null;
  language: string;
  policy: EscalationPolicy;
  /**
   * @deprecated Read `stats` (and `warnings` / `unchecked` on `getReview()`).
   */
  summary: ReviewSummary;
  /** Unified run-level counters across all verifiers. */
  stats?: Stats | null;
  credits: ReviewCredits;
  failure: ReviewFailureBlock | null;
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
  /** Filter to reviews created on or after this ISO-8601 timestamp (`created_at >= createdAfter`). */
  createdAfter?: string;
}

/** The `POST /review` receipt. `status` is always `queued`, not the current state. */
export interface ReviewStarted extends RawBody, ResponseMeta {
  review_id: string;
  status: "queued";
  /**
   * For document reviews (`reviewFile`), `true` when the original `.docx`
   * was stored and will be annotated in place on download, `false` for PDFs,
   * images, zero-retention reviews, or text reviews.
   */
  kept?: boolean;
  /**
   * `true` when a 409 `idempotency_conflict` that names the review settled
   * the call (the first submit with this key created it; `httpStatus` 409),
   * `false` on the 202 that accepted it. Non-enumerable, like `raw`.
   */
  readonly settledByConflict?: boolean;
}

export interface ReviewInput {
  /**
   * The draft, up to 50,000 characters (longer text is cut), or one public
   * http(s) URL (web page, Google Doc, direct PDF URL (.pdf and arxiv.org/pdf/<id>), YouTube video, direct image (.png, .jpg, .webp), or direct audio (.mp3, .m4a, .wav, .ogg, .webm)).
   */
  text: string;
  /**
   * Optional surrounding text for disambiguation only (1 to 1,500 Unicode
   * characters after trimming) — resolves pronouns, omitted subjects, or scope
   * in an excerpt. Omitted or `null` sends nothing. Claims are never extracted
   * from `context`, and it is not treated as evidence (use `suppliedSources` /
   * `supplied_sources` for reference documents). Not supported when `text` is
   * a URL or on `reviewFile`.
   */
  context?: string | null;
  /**
   * Assessment labels that escalate to full verification. Default
   * `["False", "Mostly False", "Mixed", "No Public Record"]`; `[]` means no
   * label rule.
   */
  verdicts?: VerificationVerdict[];
  /** Assessment confidence bands that escalate to full verification. Default `["low"]`; `[]` means no band rule. */
  confidence?: ConfidenceBand[];
  /**
   * Optional cap on total checks across all verifiers (`>= 1`, no upper cap;
   * checks all extracted statements and citations when omitted). Passing `0` is
   * deprecated: use `client.extract` to pull statements without checking them.
   */
  maxChecks?: number;
  /** Snake_case alias for `maxChecks` (`>= 1`, no upper cap; checks all when omitted). */
  max_checks?: number;
  /**
   * Optional subset of verifiers to run (`"fact"`, `"citation"`, `"math"`,
   * `"visual"`, `"logic"`, `"reference"`). Omit to run all six verifiers.
   */
  verifiers?: VerifierKind[];
  /**
   * How many of the draft's claims, most check-worthy first, get an initial
   * assessment (`>= 0`; checks all when omitted). `0` checks no claim (with `maxCitations`:
   * a review of the draft's citations only).
   */
  maxAssessments?: number;
  /** The full-verification cap (0-20). Default 5; `0` makes an assess-only review. */
  maxVerifications?: number;
  /** @deprecated No-op retained for 4.x compatibility; ignored when sending requests. */
  depth?: "standard" | "low";
  /**
   * Also check the draft's first N citations (1-20; links and DOIs, read from
   * `text`; keep a link as a markdown link, `[words](https://...)`): does
   * each source say what the draft says it does? Sent as
   * `escalate.max_citations`. Omitted or `0`: no citation is checked and
   * nothing is sent.
   */
  maxCitations?: number;
  /**
   * Also return, for each claim with a suggested rewrite (from its verification,
   * or from its assessment when it stayed on the initial verdict), the
   * smallest edits to the draft that make it say what the rewrite says, in
   * the draft's own language (`finding.suggestion.edits`, also mirrored on
   * legacy `ReviewClaim.suggested_edits`). No extra credits; the review
   * completes once they are settled. Sent as top-level `suggest_edits` when `true`.
   */
  suggestEdits?: boolean;
  /**
   * Output language of every claim and rewrite (ISO 639-1). Omit for English.
   * `"auto"` answers in the language of the draft (one language for the whole review).
   * For a draft that is only a link, the review's `language` reads `"auto"` until
   * the page is read (English if it cannot be read).
   */
  language?: string;
  /**
   * Where `review.completed` / `review.failed` go. Omitted or `null`: the
   * credential's default webhook URL. `""`: no webhook for this review. A URL:
   * that URL.
   */
  webhookUrl?: string | null;
  /** Applied to every escalated verification. Default `"private"`. */
  visibility?: "private" | "unlisted";
  /**
   * Send an `Idempotency-Key` so a retry after a network drop or a client
   * timeout returns the first review instead of starting a second one.
   * Defaults to `true`, generating a random key per call that is reused
   * across this client's own retries. Set `false` to send none (a retried
   * submit can then start, and charge for, a second review).
   */
  idempotency?: boolean;
  /**
   * A resend with the same key within 24 hours returns the same review; a new
   * key is a new review. When omitted, a random key is generated per call and
   * reused across this client's own retries. Wins over `idempotency`.
   */
  idempotencyKey?: string;
  /** Full-text source documents supplied by the caller. */
  supplied_sources?: SuppliedSource[];
  /** Alias for `supplied_sources`. */
  suppliedSources?: SuppliedSource[];
  /** URLs, DOIs, or bare domains (up to 20) to exclude from fact-check web-search evidence. */
  excludeSources?: string[] | null;
  /** Snake_case alias for `excludeSources`. */
  exclude_sources?: string[] | null;
}

export type ReviewOptions = ReviewInput;

export interface GetReviewOptions {
  /**
   * `"issues"` drops `claims[]`. Default `"full"`.
   * @deprecated Use `triage` (e.g. `{ triage: ["fix", "review"] }`) to filter `findings[]`.
   */
  view?: "full" | "issues";
  /** Filter `findings[]` to the given triage buckets (cannot be combined with `view: "issues"`). */
  triage?: readonly FindingTriage[];
  /**
   * Continuation run to report in `review.continuation` (its `run_id`). Omit
   * for the active or most recent one.
   */
  runId?: string;
  /** Snake_case alias for `runId`. */
  run_id?: string;
}

// ── Citation check (`POST /citecheck`, `GET /citechecks/{citecheck_id}`) ──

/**
 * One statement and the source it cites, for `citecheck({ pairs })`:
 * `statement` (1 to 1,000 characters) and exactly one of `url` (http or
 * https), `doi` (the DOI alone, like `10.1038/nature12373`) and `cite` (a
 * source named by its citation).
 *
 * Fields are camelCase (`citedTitle`, `citedAuthors`, `citedYear`,
 * `citedJournal`); the 2.x snake_case names still work and are deprecated.
 * The pair's own enumerable keys are read, as when it is serialized.
 * Giving both spellings with different values (compared with `Object.is`,
 * arrays element by element) throws before anything is sent; `undefined`
 * counts as not given, `null` is a value (it is sent).
 */
export interface CitationPair {
  statement: string;
  url?: string;
  doi?: string;
  /**
   * A source named by its citation, alone: a legal authority such as a US
   * case (`372 U.S. 335`, a caption may precede it), a statute
   * (`42 U.S.C. § 1983`), a regulation (`17 C.F.R. § 240.10b-5`) or an EU act
   * (`Regulation (EU) 2016/679`), or a DOI, which is the same as `doi`. One
   * citation per pair, else a 422 `invalid_cite`.
   */
  cite?: string;
  /** Up to 3 excerpts the statement quotes from the source, each 15 to 500 characters and words of the statement. */
  quotes?: string[];
  /** With `doi`: the title the reference gives. */
  citedTitle?: string;
  /** With `doi`: the authors, family names, at most 10. */
  citedAuthors?: string[];
  /** With `doi`: the year the reference gives, four digits. */
  citedYear?: string;
  /** With `doi`: the journal the reference gives. */
  citedJournal?: string;
  /** @deprecated Use `citedTitle`. Still sent as before; must equal `citedTitle` if both are given. */
  cited_title?: string;
  /** @deprecated Use `citedAuthors`. Still sent as before; must equal `citedAuthors` if both are given. */
  cited_authors?: string[];
  /** @deprecated Use `citedYear`. Still sent as before; must equal `citedYear` if both are given. */
  cited_year?: string;
  /** @deprecated Use `citedJournal`. Still sent as before; must equal `citedJournal` if both are given. */
  cited_journal?: string;
  /** Full text content of the cited source. */
  source_text?: string;
  /** Publication date (YYYY-MM-DD) of the source, if known. */
  published_date?: string;
  /** Alias for `source_text`. */
  sourceText?: string;
  /** Alias for `published_date`. */
  publishedDate?: string;
}

export type CitecheckPairInput = CitationPair;

/** Send exactly one of `text` and `pairs`. */
export interface CitecheckInput {
  /**
   * A draft, up to 50,000 characters, with its links (markdown links, bare
   * URLs, `doi:` and `doi.org` forms, `[n]` markers with a reference list).
   */
  text?: string;
  /** 1 to 20 statement-source pairs, each checked as it is. */
  pairs?: CitationPair[];
  /** With `text`: check its first N citations (1-20). Default 20. */
  maxCitations?: number;
  /**
   * The language Lenz writes the reasoning in. English when omitted; `"auto"`
   * is not accepted. Hints
   * are always in English, and the passage and the quote stay verbatim in the
   * page's language.
   */
  language?: string;
  /**
   * Where `citecheck.completed` / `citecheck.failed` go. Omitted or `null`:
   * the credential's default webhook URL. `""`: no webhook. A URL: that URL.
   */
  webhookUrl?: string | null;
  /**
   * Send an `Idempotency-Key` so a retry after a network drop or a client
   * timeout returns the first check instead of starting a second one.
   * Defaults to `true`, generating a random key per call that is reused
   * across this client's own retries. Set `false` to send none (a retried
   * submit can then start, and charge for, a second check).
   */
  idempotency?: boolean;
  /**
   * A resend with the same key within 24 hours returns the same check. When
   * omitted, a random key is generated per call. Wins over `idempotency`.
   */
  idempotencyKey?: string;
  /** Full-text source documents supplied by the caller. */
  supplied_sources?: SuppliedSource[];
  /** Alias for `supplied_sources`. */
  suppliedSources?: SuppliedSource[];
}

export type CitecheckOptions = CitecheckInput;

/** The `POST /citecheck` receipt. `status` is always `queued`. */
export interface CitecheckStarted extends RawBody, ResponseMeta {
  citecheck_id: string;
  status: "queued";
  /**
   * `true` when a 409 `idempotency_conflict` that names the check settled the
   * call (`httpStatus` 409), `false` on the 202 that accepted it.
   * Non-enumerable, like `raw`.
   */
  readonly settledByConflict?: boolean;
}

export interface CitecheckPolicy extends RawBody {
  /** How many citations are checked (for pairs, the number of pairs). */
  max_citations: number | null;
}

/** Counts over the check, as on a review's `summary`. */
export interface CitecheckSummary extends RawBody {
  /** Citations in the text, or the pairs sent; `null` until read. */
  citations_found: number | null;
  citations_selected: number | null;
  citation_limit: number | null;
  /** `citations_found` is over `citation_limit`. */
  citation_limit_exceeded?: boolean | null;
  /** @deprecated Read `citation_limit_exceeded`; the same value. */
  citation_limit_reached: boolean | null;
  citation_checks: ReviewCitationCheckCounts | null;
  citation_issues: number;
}

/**
 * Where a citation check stands. `running` is the canonical in-progress status
 * on API `2026-10-11` (`checking` is kept for legacy `2026-05-13` responses);
 * `completed`, `failed` and `cancelled` are terminal (`cancelled`: it was
 * stopped elsewhere; the original API shape says `failed` with failure class
 * `cancelled`).
 */
export type CitecheckStatus =
  | "queued"
  | "running"
  | "checking"
  | "completed"
  | "failed"
  | "cancelled";

/** `GET /citechecks/{id}`: a citation check, with the review's citation rows. */
export interface Citecheck extends RawBody, ResponseMeta {
  citecheck_id: string;
  status: CitecheckStatus;
  /** `null` until terminal. Five-value run result. */
  result?: RunResult | null;
  /**
   * `null` until terminal. `incomplete`: a citation could not be checked
   * for a reason of ours.
   * @deprecated Read `result`.
   */
  outcome: ReviewOutcome | null;
  created_at: string;
  completed_at: string | null;
  /** The language the reasoning is written in (ISO 639-1); absent from older servers. */
  language?: string;
  /** How long to wait before polling again; `null` once terminal. */
  poll_after_seconds: number | null;
  policy: CitecheckPolicy;
  summary: CitecheckSummary;
  credits: ReviewCredits;
  citations: ReviewCitation[];
  citation_issues: ReviewCitationIssue[];
  citation_failures: ReviewCitationFailure[];
  /**
   * The text's citations past the ones checked (up to 100): found but not
   * checked. `null` until the text is read; `[]` for pairs.
   */
  more_citations: ReviewMoreCitation[] | null;
  /** On `failed`, why. */
  failure: ReviewFailureBlock | null;
}

export interface CitecheckAndWaitOptions {
  /**
   * Deadline for the wait, started after the submit (since 3.0; before, it
   * included the submit). Default 600,000 ms (10 min). `0` or less reads the
   * check once.
   */
  timeoutMs?: number;
  /** Called with the check on every poll whose body changed. A throw inside it is swallowed. */
  onUpdate?: (check: Citecheck) => void;
  /** See {@link RequestOptions.signal}: stops the submit, every poll and every sleep. */
  signal?: AbortSignal;
  /** See {@link RequestOptions.headers}: sent on every request of the call. */
  headers?: Record<string, string | null | undefined>;
  /** Retries of the submit (a whole number, 0 or more). Each poll is one attempt. */
  maxRetries?: number;
  /**
   * Cancel the run on the server when `signal` fires after the run was
   * accepted (default `false`: an abort only stops waiting, and the run goes
   * on and is charged for the citations it checks). With `true`, the call sends the
   * matching cancel once (`cancelCitecheck`), one best-effort attempt within 5 s,
   * then throws the same `LenzAbortError` as without it. A cancelled check
   * refunds only the citations it had not checked; one that completed first
   * is billed as a completed run. A
   * cancel that fails, or that finds the run already ended, is reported to
   * the client's `logger.warn` (with the id only) and never thrown. An abort
   * during the submit cancels nothing (resend with the error's
   * `idempotencyKey`), and the wait's own `timeoutMs` running out is not an
   * abort: it never cancels. `AbortSignal.timeout(ms)` passed as `signal` is
   * an abort. Per call only: `withOptions` does not take it.
   */
  cancelOnAbort?: boolean;
}

export interface ReviewAndWaitOptions {
  /**
   * Deadline for the wait, started after the submit (since 3.0; before, it
   * included the submit). Default 600,000 ms (10 min). `0` or less reads the
   * review once.
   */
  timeoutMs?: number;
  /**
   * Called with the review on every poll whose body changed. A throw inside
   * it is swallowed and never breaks the wait.
   */
  onUpdate?: (review: ReviewFull) => void;
  /** See {@link RequestOptions.signal}: stops the submit, every poll and every sleep. */
  signal?: AbortSignal;
  /** See {@link RequestOptions.headers}: sent on every request of the call. */
  headers?: Record<string, string | null | undefined>;
  /** Retries of the submit (a whole number, 0 or more). Each poll is one attempt. */
  maxRetries?: number;
  /**
   * Cancel the run on the server when `signal` fires after the run was
   * accepted (default `false`: an abort only stops waiting, and the run goes
   * on and is charged for what it delivers). With `true`, the call sends the
   * matching cancel once (`cancelReview`), one best-effort attempt within 5 s,
   * then throws the same `LenzAbortError` as without it. A cancelled review
   * stays charged for what it had delivered (only the rest is refunded); one
   * that completed first is billed as a completed run. A
   * cancel that fails, or that finds the run already ended, is reported to
   * the client's `logger.warn` (with the id only) and never thrown. An abort
   * during the submit cancels nothing (resend with the error's
   * `idempotencyKey`), and the wait's own `timeoutMs` running out is not an
   * abort: it never cancels. `AbortSignal.timeout(ms)` passed as `signal` is
   * an abort. Per call only: `withOptions` does not take it.
   */
  cancelOnAbort?: boolean;
}

/** Options configuring how claims and citations are escalated for full verification in `reviewFile`. */
export interface ReviewEscalateOption {
  verdicts?: VerificationVerdict[];
  confidence?: ConfidenceBand[];
  maxAssessments?: number;
  maxVerifications?: number;
  /** @deprecated No-op retained for 4.x compatibility; ignored when sending requests. */
  depth?: "standard" | "low";
  maxCitations?: number;
  suggestEdits?: boolean;
}

/** Options for submitting a document, image, or audio file for review via `POST /api/v1/review/file`. */
export interface ReviewFileOptions extends RequestOptions {
  /**
   * The filename of the document, image, or audio file (e.g. `"report.docx"`, `"paper.pdf"`, `"chart.png"`, or `"recording.mp3"`).
   * Required when passing an `ArrayBuffer` or `Uint8Array`. For `Blob`,
   * defaults to `(blob as File).name` if present.
   */
  filename?: string;
  /** Output language of claims and rewrites (ISO 639-1, or `"auto"`). */
  language?: string;
  /** Escalation rules controlling assessment and verification limits. */
  escalate?: ReviewEscalateOption;
  /** Assessment labels that escalate to full verification. */
  verdicts?: VerificationVerdict[];
  /** Assessment confidence bands that escalate to full verification. */
  confidence?: ConfidenceBand[];
  /**
   * Optional cap on total checks across all verifiers (`>= 1`, no upper cap;
   * checks all extracted statements and citations when omitted). Passing `0` is
   * deprecated: use `client.extractFile` to pull statements without checking them.
   */
  maxChecks?: number;
  /** Snake_case alias for `maxChecks` (`>= 1`, no upper cap; checks all when omitted). */
  max_checks?: number;
  /**
   * Optional subset of verifiers to run (`"fact"`, `"citation"`, `"math"`,
   * `"visual"`, `"logic"`, `"reference"`). Omit to run all six verifiers.
   */
  verifiers?: VerifierKind[];
  /** How many of the document's claims get an initial assessment (`>= 0`; checks all when omitted). */
  maxAssessments?: number;
  /** The full-verification cap (0-20). */
  maxVerifications?: number;
  /** @deprecated No-op retained for 4.x compatibility; ignored when sending requests. */
  depth?: "standard" | "low";
  /** Also check the document's first N citations (1-20). */
  maxCitations?: number;
  /** Return suggested edits for claims with rewrites. */
  suggestEdits?: boolean;
  /** First PDF page to read (1-indexed, inclusive, 1-300; PDF files only). */
  startPage?: number;
  /** Last PDF page to read (1-indexed, inclusive, 1-300; PDF files only). */
  endPage?: number;
  /** Full-text source documents supplied by the caller. */
  suppliedSources?: SuppliedSource[];
  /** Alias for `suppliedSources`. */
  supplied_sources?: SuppliedSource[];
  /** URLs, DOIs, or bare domains (up to 20) to exclude from fact-check web-search evidence. */
  excludeSources?: string[] | null;
  /** Snake_case alias for `excludeSources`. */
  exclude_sources?: string[] | null;
  /** Webhook URL for `review.completed` / `review.failed` notifications. */
  webhookUrl?: string;
  /** Applied to every escalated verification. Default `"private"`. */
  visibility?: "private" | "unlisted";
  /**
   * Send an `Idempotency-Key` so a retry returns the first review instead
   * of starting a second one. Defaults to `true`.
   */
  idempotency?: boolean;
  /** Optional idempotency key to prevent duplicate processing on retries. */
  idempotencyKey?: string;
}

/** Options for `reviewFileAndWait`. */
export interface ReviewFileAndWaitOptions extends Omit<ReviewFileOptions, "webhookUrl"> {
  /**
   * Deadline for the wait in milliseconds. Default 600,000 ms (10 min).
   */
  timeoutMs?: number;
  /**
   * Progress callback called on intermediate updates.
   */
  onProgress?: (review: ReviewFull) => void;
  /**
   * Callback called with the full review on every poll whose body changed.
   */
  onUpdate?: (review: ReviewFull) => void;
  /**
   * Whether to cancel the review on the server if the wait times out.
   */
  cancelOnTimeout?: boolean;
  /**
   * Whether to cancel the review on the server when `signal` fires.
   */
  cancelOnAbort?: boolean;
}

export type ReviewExportFormat = "docx" | (string & Record<never, never>);

export interface ExportReviewOptions extends RequestOptions {
  /** Export file format. Default `"docx"`. */
  format?: ReviewExportFormat;
}

export interface ReviewExport {
  /** Raw binary bytes of the exported document. */
  data: Uint8Array;
  /** Suggested filename from Content-Disposition (e.g. `"report (checked by Lenz).docx"`). */
  filename: string;
  /** MIME type from Content-Type header. */
  content_type: string;
  /** Export format requested (e.g. `"docx"`). */
  format: string;
  /** `"original"` if the uploaded file was annotated in-place, `"rebuilt"` if synthesized from text, or `null`. */
  source: string | null;
}

// ── Verifier check (`POST /check`, `GET /checks/{check_id}`, `POST /checks/{check_id}/cancel`) ──

/**
 * Lifecycle status of a `/check` run. `running` is the canonical in-progress
 * status (`verifying` is kept for compatibility with earlier responses).
 */
export type CheckStatus = "queued" | "running" | "verifying" | "completed" | "failed" | "cancelled";

/**
 * One item passed to `client.check({ items })` or `client.check({ statements })`:
 * either a statement string, an {@link ExtractedStatement} (`{ statement, positions? }`),
 * a checkable {@link UncheckedItem} (`verifier: "fact" | "citation"`),
 * or a structured statement/citation item.
 */
export type CheckItemInput =
  | string
  | (Extract<UncheckedItem, { verifier: "fact" | "citation" }> & { index: number })
  | {
      /** Only checkable `UncheckedItem` rows (`fact` or `citation` with numeric `index`) carry `verifier`; use `continueReview` for other verifiers or `item_id` items. */
      verifier?: never;
      /** Statement text to check (optional when `reviewId` and `reviewIndex` / `review_index` are set). */
      statement?: string;
      /**
       * With `reviewId`: 0-based statement or citation occurrence index in the parent review.
       * @deprecated Use `client.continueReview` with `itemIds` instead.
       */
      reviewIndex?: number | null;
      /**
       * Snake_case alias for `reviewIndex`.
       * @deprecated Use `client.continueReview` with `itemIds` instead.
       */
      review_index?: number | null;
      /**
       * With `reviewId` and `reviewIndex` on a citation item: optional disambiguating citation target.
       * @deprecated Use `client.continueReview` with `itemIds` instead.
       */
      citation?: string | null;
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
  /**
   * Which verifier to run: `"fact"` (default) or `"citation"`. `"math"` and
   * `"logic"` are accepted but deprecated here: use `client.review` with
   * `verifiers: ["math"]` or `verifiers: ["logic"]`. `"visual"` and
   * `"reference"` are part of {@link VerifierKind} for review findings and are
   * rejected on `/check`.
   */
  verifier?: VerifierKind;
  /**
   * `review_id` of an existing `/review` owned by the caller. The check
   * inherits the review's context and records completed findings on it.
   * @deprecated Use `client.continueReview` or `client.continueReviewAndWait`
   * to check what a review left open.
   */
  reviewId?: string | null;
  /**
   * Snake_case alias for `reviewId`.
   * @deprecated Use `client.continueReview` or `client.continueReviewAndWait`
   * to check what a review left open.
   */
  review_id?: string | null;
  /** Statements or structured items to check (1 to 20). */
  items?: CheckItemInput[];
  /** Alias for `items`: statements or structured items to check (1 to 20). */
  statements?: CheckItemInput[];
  /** Convenience for checking a single statement. */
  statement?: string;
  /**
   * Populate `findings[].suggestion` (`rewrite`, plus surgical `edits` when
   * linked to a review) where a correction is established (not emitted for
   * `verifier: "citation"`; `reviewId`-linked checks inherit `true` if the
   * parent review enabled `suggestEdits`).
   */
  suggestEdits?: boolean;
  /** Snake_case alias for `suggestEdits`. */
  suggest_edits?: boolean;
  /**
   * @deprecated Use `suggestEdits` instead. Accepted for backward compatibility
   * and serialized as `suggest_edits` on the wire.
   */
  suggestRewrite?: boolean;
  /**
   * @deprecated Use `suggestEdits` instead. Snake_case alias for `suggestRewrite`.
   */
  suggest_rewrite?: boolean;
  /** Shared context for the statements: brief entity/scope disambiguation (up to 1,000 chars, not evidence) for `"fact"`, or surrounding passage/table context (up to 10,000 chars) for `"math"` and `"logic"`. */
  context?: string;
  /** Output language code (ISO 639-1, or `"auto"`). */
  language?: string;
  /** Visibility for fact verifications (`"private"` or `"unlisted"`). */
  visibility?: "private" | "unlisted";
  /** Caller-supplied reference documents (up to 50). */
  suppliedSources?: SuppliedSource[];
  /** Snake_case alias for `suppliedSources`. */
  supplied_sources?: SuppliedSource[];
  /** URLs, DOIs, or bare domains (up to 20) to exclude from search evidence when `verifier` is `"fact"`. */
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
  /**
   * Deadline for the wait in milliseconds, started after the submit.
   * Default 600,000 ms (10 min). `0` or less reads the check once.
   */
  timeoutMs?: number;
  /** Minimum polling interval in milliseconds. */
  pollIntervalMs?: number;
  /** Called with the check on intermediate polls. */
  onProgress?: (check: CheckResult) => void;
  /** Called with the check on every poll whose body changed. */
  onUpdate?: (check: CheckResult) => void;
  /** Cancel the check on the server (`POST /checks/{id}/cancel`) when `signal` fires after the check was accepted. */
  cancelOnAbort?: boolean;
}

/** Full `/check` resource returned by `POST /api/v1/check`, `GET /api/v1/checks/{check_id}`, `checkAndWait()`, and `cancelCheck()`. */
export interface CheckResult extends RawBody, ResponseMeta {
  check_id: string;
  verifier: VerifierKind;
  status: CheckStatus;
  /** `null` until terminal. Five-value run result. */
  result?: RunResult | null;
  /**
   * @deprecated Read `result`.
   */
  outcome: ReviewOutcome | null;
  created_at: string;
  completed_at: string | null;
  language: string;
  poll_after_seconds: number | null;
  /** Live progress while the check is running; `null` once terminal. */
  progress?: RunProgress | null;
  /** Unified run-level counters for this check. */
  stats?: Stats | null;
  /** Non-fatal warnings recorded during the check. */
  warnings?: RunWarning[];
  credits: ReviewCredits;
  findings: Finding[];
  failure: Failure | null;
  /**
   * `true` when a 409 `idempotency_conflict` that names the check settled the
   * call (`httpStatus` 409), `false` on a normal 200/202 response.
   * Non-enumerable, like `raw`.
   */
  readonly settledByConflict?: boolean;
}

/** Alias for {@link CheckResult}. */
export type Check = CheckResult;

/** Standalone verifier kinds accepted by `/check` and `GET /checks`. */
export type CheckVerifierKind = "fact" | "citation" | "math" | "logic";

/** Canonical lifecycle statuses returned by `GET /checks`. */
export type CheckListStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** Summary of one check returned by `GET /checks` (`client.listChecks()`). */
export interface CheckSummary extends RawBody {
  check_id: string;
  verifier: CheckVerifierKind;
  status: CheckListStatus;
  result: RunResult | null;
  /** Parent review id when this check was linked to a review; `null` for standalone checks. */
  review_id: string | null;
  created_at: string;
  completed_at: string | null;
  language: string;
  stats: Stats;
  credits: ReviewCredits;
  failure: (Omit<Failure, "failure_reason"> & { failure_reason?: string | null }) | null;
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
  /** Filter by verifier (`"fact"`, `"citation"`, `"math"`, or `"logic"`). */
  verifier?: CheckVerifierKind;
  /** Filter to checks linked to a parent review id. */
  reviewId?: string;
  /** Filter by status (`"queued"`, `"running"`, `"completed"`, `"failed"`, `"cancelled"`). */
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
