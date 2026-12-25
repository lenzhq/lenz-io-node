# lenz-io

Official Node SDK for the [Lenz Accuracy Verification API](https://lenz.io/developers) — check the facts, figures, and citations in your work so you can sign off or publish with confidence.

- `review` (`reviewFile`) — review a whole document (plain text, public URL, `.docx`, `.pdf`, `.png`, `.jpg`, `.webp`, `.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) in one async call across six verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`), returning unified `findings[]`, `stats`, `warnings`, `unchecked[]`, and `suggestion` (`rewrite` and `edits`).
- `continueReview` (`continueReviewAndWait`) — check what a finished review left open (`unchecked[]` items, unbilled failed findings, and verifiers in `pending_verifiers`) without resubmitting the document.
- `extract` (`extractFile`) — pull checkable factual statements (`statements[].statement`, `statements[].positions`) out of text, a public URL (web page, Google Doc, direct PDF URL, YouTube video, direct image or audio), or an uploaded file, optionally narrowed with `focus`. Costs 1 check per uncached call returning at least one statement (0 checks when nothing is found or served from cache; 1,000 calls/account/day cap).
- `check` — run `fact` or `citation` on 1 to 20 statements and get back `findings[]` (for the other verifiers, use `review` / `reviewFile` with `verifiers`). Fact checking is adaptive (no `depth` parameter): returns `200` when settled at once, or `202` queued when a fuller four-stage investigation runs at no extra check cost (`checkAndWait` polls to completion).

Legacy single-purpose endpoints (`assess`, `verify`, `verifyBatch`, `citecheck`) remain supported for backward compatibility.

Built for teams shipping AI-generated content, client deliverables, or research reports — document and publishing pipelines where primary-source evidence and an audit trail matter. Low-latency chat or voice guardrails do a different job.

## First call

```bash
npm install lenz-io
export LENZ_API_KEY=lenz_...   # from https://lenz.io/api-credentials (a free account includes signup checks)
```

```ts
import { Lenz } from "lenz-io";

const client = new Lenz(); // reads LENZ_API_KEY

// 1. Review a draft end-to-end (/review -> review.findings)
const review = await client.reviewAndWait({
  text: "The EU AI Act entered into force on 1 August 2024. Fines reach 7% of global annual turnover.",
  maxChecks: 30,
  suggestEdits: true,
});
console.log(review.result); // clean | needs_review | issues_found | incomplete | unchecked
for (const f of review.findings) {
  console.log(f.verifier, f.triage, f.verdict, f.confidence, f.statement);
  if (f.suggestion?.rewrite) console.log("  Suggested rewrite:", f.suggestion.rewrite);
}

// 2. Extract statements from text or a file (/extract -> extracted.statements)
const extracted = await client.extract({
  text: "Acme Corp announced Q3 earnings of $12M, beating expectations.",
  locate: true,
});
for (const s of extracted.statements ?? []) {
  console.log(s.statement, s.positions);
}

// 3. Check statements with a specific verifier (/check -> check.findings)
const check = await client.checkAndWait({
  verifier: "fact",
  items: ["The Eiffel Tower is in Berlin."],
});
for (const f of check.findings) {
  console.log(f.verdict, f.confidence, f.statement);
}
```

## Review a draft

Review plain text (up to 150,000 characters), a public URL (web page, Google Doc, direct PDF URL including `arxiv.org/pdf/<id>`, YouTube video, direct image, or direct audio), or upload a file (`.docx`, `.pdf`, `.png`, `.jpg`, `.webp`, `.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) via `reviewFile`.

```ts
import { Lenz, isFlagged } from "lenz-io";

const client = new Lenz({ apiKey: "lenz_..." });

const draft = `
The EU AI Act entered into force on 1 August 2024, and its obligations for
general-purpose models applied from 2 August 2025. Fines for prohibited
practices reach 7% of global annual turnover. About 40% of European
companies had started compliance work by the end of 2024.
`;

// One call: extract statements and citations, run verifiers, and suggest minimal edits
const review = await client.reviewAndWait({ text: draft, maxChecks: 30, suggestEdits: true });
console.log(review.result); // clean | needs_review | issues_found | incomplete | unchecked
for (const f of review.findings) {
  if (isFlagged(f)) {
    console.log(f.verifier, f.triage, f.verdict, f.confidence, f.statement);
    if (f.suggestion?.rewrite) console.log("  Suggested rewrite:", f.suggestion.rewrite);
  }
}
```

`review` extracts the draft's statements and inline citations and checks all of them, or the most check-worthy items up to `maxChecks` (`>= 1`) if you set it. It runs the applicable verifiers (`fact`, `citation`, `math`, `logic`, `reference`, plus `visual` on `.docx`/`.pdf` uploads), at 1 check per checked factual statement:

```ts
await client.review({
  text: draft,
  maxChecks: 30, // cap on total checks across verifiers (>= 1; omit to check everything)
  suggestEdits: true, // compute minimal span replacements in finding.suggestion.edits
  suppliedSources: [{ title: "Internal Q3 Filing", text: "..." }], // optional reference documents
});
```

- **`result`** is the field to branch on once the review ends: `clean`,
  `needs_review`, `issues_found`, `incomplete` (a check failed), or `unchecked`
  (the review failed before checking anything). `clean` covers the items the
  review checked within `maxChecks`.
- **`findings`** lists every checked finding across all verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) in review order, or only specific triage buckets when polled with `{ triage: ["fix", "review"] }`. Clean internal checks (`math`, `visual`, `logic`, `reference`) pass silently without emitting a finding. Each `Finding` carries `item_id`, `index`, `verifier`, `status`, `triage` (`"fix" | "review" | "ok" | "not_checked"` — branch on `f.triage === "fix" || f.triage === "review"` or `isFlagged(f)`), `statement`, `positions`, `verdict` (`Accurate`, `Mostly accurate`, `Mixed`, `Mostly inaccurate`, `Inaccurate`, or `No Public Record` for `fact`/`math`/`visual`/`logic`/`reference`; `Supported`, `Partly supported`, `Contradicted`, `Unsupported`, or `Not checked` for `citation`), `confidence`, `rationale`, `suggestion` (`{ rewrite, edits }`), `fact` (`FactFindingDetail | null` — `sources`, `sources_researched`, `url`, and owner-only `coverage`), `citation` (`CitationFindingDetail | null`), and `failure`.
- **`stats`** (`Stats | null`) reports unified run-level counters across all verifiers: `triage` (`{ fix, review, ok, not_checked }`), `completed`, `failed`, `unchecked`, `sources`, and `domains`.
- **`warnings`** (`RunWarning[]`) records non-fatal document- or verifier-level warnings (`{ code, verifier, message }`), such as input truncation or skipped verifiers.
- **`unchecked`** (`UncheckedItem[] | null`) lists items found in the draft that were not checked, because they fell beyond `maxChecks` or the review stopped early (`{ item_id, verifier, statement, citation, positions }`, across all six verifiers), replacing the deprecated `more_claims`, `more_claim_locations`, and `more_citations` lists. Check them with `client.continueReviewAndWait(review.review_id)`, or pass specific `item_id` values in `itemIds`.
- **`pending_verifiers`** (`VerifierKind[]`) names enabled verifiers whose discovery stage did not finish before the review stopped. Continuing the review resumes discovery for them.
- **`continuation`** (`ReviewContinuation | null`) reports the active or most recent continuation run: `run_id`, `status`, `progress` (`{ total, completed, failed, remaining }`), `credits.charged`, and `failure`. It is `null` when the review has not been continued.
- **`suggestion.rewrite`** on a finding is a standalone corrected statement supported by the check; it is not verified itself, so review it or run it through `check` before publishing.
- **`positions`** on each finding or `unchecked` item marks where the draft makes the statement (at most 10 spans). A `Position` is `{ start, end, text }`: `start` / `end` count Unicode code points, so slice with `Array.from(text).slice(start, end).join("")`, and `text` is the passage. For a URL or file upload `start` / `end` are `null` and `text` still carries the passage. `positions` is `null` when the statement could not be located.
- **Deprecated legacy fields** (`outcome`, `summary`, `is_issue`, `issues`, `failures`, `claims`, `citations`, `citation_issues`, `citation_failures`, `more_claims`, `more_claim_locations`, `more_citations`, and input knobs `maxAssessments`, `maxVerifications`, `maxCitations`, `verdicts`, `confidence`) remain populated and accepted for 2.x/3.x callers; prefer `result`, `stats`, `warnings`, `triage`, `findings`, `unchecked`, and `maxChecks`.

**Checking the draft's citations.** Passing `maxChecks` on `/review` checks inline citations (markdown links `[words](https://...)`, bare URLs, DOIs, statutes, and cases) alongside factual statements within the unified `maxChecks` budget. Keep links formatted as markdown links when sending plain text so `/review` can read the target URLs. To check structured statement-source pairs without running other verifiers, call `client.checkAndWait({ verifier: "citation", items })`:

```ts
const review = await client.reviewAndWait({ text: draft, maxChecks: 30 });
const triage = review.stats?.triage;
console.log(
  `${review.stats?.completed ?? 0} checked (${triage?.fix ?? 0} fix, ${triage?.review ?? 0} review, ${review.stats?.unchecked ?? 0} unchecked)`,
);
for (const w of review.warnings ?? []) {
  console.warn(`Warning [${w.code}]: ${w.message}`);
}
for (const f of review.findings) {
  if (f.verifier === "citation" && isFlagged(f)) {
    console.log(
      f.triage,
      f.verdict,
      f.citation?.reason,
      f.citation?.cited.url ?? f.citation?.cited.doi,
      f.statement,
    );
    if (f.citation?.snippet) console.log("  The source says:", f.citation.snippet);
  }
}
```

Citation findings in `review.findings` carry `verdict` (`Supported`, `Partly supported`, `Contradicted`, `Unsupported`, or `Not checked`) and `citation` (`cited`, `source`, `reason`, `snippet`, `missing_quote`, `registry`, `hint`). When `verdict` is `Unsupported`, `citation.reason` names the specific cause (`doi_not_found`, `page_not_found`, `quote_not_in_source`, `not_in_source`, or `metadata_mismatch`). `Partly supported` (the source backs part of the statement) is reported with its snippet (`triage: "review"`). Any finding with `triage: "fix"` sets `result` to `issues_found`; `triage: "review"` with no `"fix"` findings sets `result` to `needs_review`.

**Suggested edits.** `suggestEdits: true` also returns, for each finding with a
suggested rewrite, the smallest edits to the draft that make it say what
the rewrite says, in the draft's own language (`finding.suggestion.edits`). They cost no extra checks, and
the review completes once they are settled. Each edit is a span of the `text` you sent (`start`/`end` in
code points, `text` the exact slice) and its `replacement`. An empty `edits`
means no edit could be made safely, or it could not be computed. They are not
themselves verified. Two findings that share a passage can return overlapping
edits: apply one of them.

Offsets all index the text you sent, so apply every finding's edits together,
from the end of the text back:

```ts
const review = await client.reviewAndWait({ text: draft, suggestEdits: true });
const edits = review.findings
  .flatMap((f) => f.suggestion?.edits ?? [])
  .sort((a, b) => b.start - a.start);
const chars = Array.from(draft); // code points
let takenFrom = chars.length;
for (const e of edits) {
  // skip an edit that overlaps one applied, or whose text the draft no longer holds
  if (e.end <= takenFrom && chars.slice(e.start, e.end).join("") === e.text) {
    chars.splice(e.start, e.end - e.start, ...Array.from(e.replacement));
    takenFrom = e.start;
  }
}
const edited = chars.join("");
```

`reviewAndWait` polls on the review's own `poll_after_seconds` and takes
`{ timeoutMs, onUpdate }`: `onUpdate(review)` fires on every poll that changed
the review, so you can show the quick verdicts as they land. It throws
`ReviewFailedError` (`hint`, `review`, whose `failure.code` says why) when the review fails and
`ReviewTimeoutError` (`reviewId`, `partial`) at the deadline (10 minutes by
default); the review keeps running, so read it later with
`client.getReview(reviewId)`. Without waiting: `client.review(...)` returns
`{ review_id }`, and `client.getReview(reviewId, { triage: ["fix", "review"] })` returns
the review filtered to the requested triage buckets.

**Continuing a review.** `continueReviewAndWait` checks what a finished review left open, without resubmitting the document. With no options it runs every eligible item and resumes discovery for any verifier in `pending_verifiers`:

```ts
const continued = await client.continueReviewAndWait(review.review_id);
console.log(continued.continuation?.status); // completed | failed | cancelled
console.log(continued.findings.length, "findings on the review");
```

To run part of what is left, pass `itemIds` or `verifiers` (one or the other, not both). `maxChecks` caps the run:

```ts
const itemIds = (review.unchecked ?? [])
  .filter((u) => u.verifier === "fact")
  .flatMap((u) => (u.item_id ? [u.item_id] : []))
  .slice(0, 200);
if (itemIds.length > 0) {
  await client.continueReviewAndWait(review.review_id, { itemIds, maxChecks: 10 });
}
```

- **`itemIds`** takes up to 200 `itm_...` values from `review.unchecked`, or from failed `review.findings` that were not charged.
- **Results** join the parent review's `findings`. A continuation that ends `failed` or `cancelled` is returned, not thrown: read `continuation.status` and `continuation.failure`.
- **Settings** come from the original review: webhook URL, visibility, language, supplied sources, and source exclusions.
- **Errors:** only one continuation can be active per review; a second throws a 409 `review_running`. Once the original content has expired, the call throws `LenzGoneError` (410 `content_expired`).

Without waiting, `continueReview` returns the full review when nothing eligible remains (HTTP `200`, 0 checks charged), or a receipt when a run starts (HTTP `202`). Poll that run by its `run_id`:

```ts
const res = await client.continueReview(review.review_id, { verifiers: ["math", "logic"] });
if ("findings" in res) {
  console.log("Nothing left to check:", res.result);
} else {
  const current = await client.getReview(res.review_id, { runId: res.continuation.run_id });
  console.log(current.continuation?.status, current.continuation?.progress.remaining);
}
```

**Listing reviews.** List your reviews, newest first, paginated or across all pages:

```ts
// One page (default 20, up to 100), optionally filtered by status or createdAfter:
const page = await client.listReviews({ page: 1, pageSize: 20, status: "completed" });
console.log(page.items, page.total);

// Or iterate across all pages:
for await (const r of client.listAllReviews({ pageSize: 50, status: "completed" })) {
  console.log(r.review_id, r.status);
}
```

**Reviewing document files (.docx, .pdf), images (.png, .jpg, .webp), and audio recordings (.mp3, .m4a, .wav, .ogg, .webm).** Instead of raw text, you can upload Word documents, PDFs, standalone images, or audio files directly using `reviewFile` and `reviewFileAndWait`. Pass a `Uint8Array`, `ArrayBuffer`, or `Blob`:

```ts
import { readFile, writeFile } from "node:fs/promises";

// Submit and wait for a Word document, PDF, image, or audio recording:
const docxBytes = await readFile("report.docx");
const review = await client.reviewFileAndWait(docxBytes, { filename: "report.docx" });

// Or submit without waiting and poll later (works for .pdf, .png, .jpg, .webp, .mp3, .m4a, .wav, .ogg, .webm too):
const imgBytes = await readFile("chart.png");
const started = await client.reviewFile(imgBytes, { filename: "chart.png" });
const completed = await client.waitForReview(started.review_id);
```

**Exporting annotated documents (`.docx` or `.pdf`).** Export an annotated `.docx` with Word comments and tracked changes for flagged issues, or a sign-off `.pdf` report (`format: "pdf"`):

```ts
const doc = await client.exportReview(review.review_id);
await writeFile(doc.filename ?? "annotated.docx", doc.data);
```

**Deleting a review.** Remove a review from your account idempotently (`true` on `200` or `404`):

```ts
await client.deleteReview(review.review_id);
```

Checks: 1 check per fact statement (fuller four-stage investigations inside `/review` carry 0 extra charge), 1 check per checked citation, and 0 checks for clean `math` / `visual` / `logic` / `reference` checks (1 check when an issue is surfaced); `review.credits.charged` (wire key `credits`) reports total checks billed. A resend with the same `idempotencyKey` within 24 hours returns the same review; a new key starts a new review.

A runnable version is in [`examples/core/review-draft.ts`](examples/core/review-draft.ts).

## Extract statements and check with a verifier

Use `extract` (`POST /api/v1/extract`, `POST /api/v1/extract/file`) to pull checkable factual statements (`extracted.statements`) from text, URLs, or files, and `check` (`POST /api/v1/check`, `GET /api/v1/checks/{check_id}`, `POST /api/v1/checks/{check_id}/cancel`) to run one verifier (`fact` or `citation`) on 1 to 20 items. To check a whole document across all verifiers, use `review` / `reviewFile`:

```ts
const extracted = await client.extract({
  text: "The Great Wall of China is visible from space. Water boils at 100°C at sea level.",
  locate: true,
});
for (const s of extracted.statements ?? []) {
  console.log(s.statement, s.positions);
}

// Run an adaptive fact check with entity/scope disambiguation and source exclusions:
const check = await client.checkAndWait({
  verifier: "fact",
  items: (extracted.statements ?? []).slice(0, 20),
  context: "General astronomy and physics statements",
  excludeSources: ["example-blog.com"],
  suggestEdits: true,
});
for (const f of check.findings) {
  console.log(f.verifier, f.verdict, f.confidence, f.statement);
  if (f.suggestion?.rewrite) console.log("  Suggested rewrite:", f.suggestion.rewrite);
}
```

Key options on `check` and `checkAndWait`:

- **`verifier`**: `"fact"` (default — adaptive multi-model verification against external primary sources; does **not** take a `depth` parameter), or `"citation"` (URLs, DOIs, statutes, cases). `"math"` and `"logic"` are still accepted here but deprecated: call `review` with `verifiers: ["math"]` or `verifiers: ["logic"]` instead.
- **`context`** (top-level or per-item `items[i].context`): brief entity/scope disambiguation (up to 1,000 characters, used for disambiguation rather than treated as evidence) on `"fact"`, or surrounding passage/table context (up to 10,000 characters) on `"math"` and `"logic"`. Not accepted on `"citation"`.
- **`excludeSources`**: up to 20 URLs, DOIs, or bare domains excluded from search evidence when `verifier` is `"fact"` (useful when checking your own already-published page so Lenz does not cite it back).
- **`suppliedSources`**: up to 50 caller-supplied reference documents (`{ text, title, url, doi, cite }`).
- **`reviewId`, `items[i].reviewIndex`, and `items[i].citation`** (deprecated): these link a `/check` call to an existing `/review` you own, and still work. To check what a review left open, call `continueReviewAndWait`, which covers all six verifiers in one run:

```ts
if (review.unchecked?.length) {
  const continued = await client.continueReviewAndWait(review.review_id);
  console.log(continued.continuation?.progress.completed);
}
```

When a check settles synchronously (`math`, `logic`, or an immediately settled/cached `fact` check), `POST /api/v1/check` returns HTTP `200` with `status: "completed"`. When an asynchronous investigation runs (`fact` or `citation`), `client.check(...)` returns HTTP `202` (`status: "queued"`); poll with `client.getCheck(checkId)`, wait with `client.checkAndWait(...)`, cancel with `client.cancelCheck(checkId)`, or handle `check.completed` / `check.failed` / `check.cancelled` webhooks (`CheckCompleted`, `CheckFailed`, `CheckCancelled`). See [`examples/core/check.ts`](examples/core/check.ts).

## Check citations

Check structured statement-source pairs (`url`, `doi`, or legal/statutory `cite`) with `client.checkAndWait({ verifier: "citation", items })`:

```ts
const citCheck = await client.checkAndWait({
  verifier: "citation",
  items: [
    {
      statement: "Water boils at 100 degrees Celsius at sea level.",
      url: "https://en.wikipedia.org/wiki/Boiling_point",
    },
    {
      statement: "Diamond sensors can measure temperature in a living cell.",
      doi: "10.1038/nature12373",
      citedYear: "2013",
    },
    {
      statement: "Every person who under color of statute deprives rights is liable.",
      cite: "42 U.S.C. § 1983",
    },
  ],
});
for (const f of citCheck.findings) {
  if (isFlagged(f)) {
    console.log(f.triage, f.verdict, f.citation?.reason, f.statement);
  }
}
```

The standalone `citecheck` / `citecheckAndWait` methods (`POST /api/v1/citecheck`, `GET /api/v1/citechecks/{citecheck_id}`) also remain supported for checking inline links across a whole text draft without running the other verifiers, or checking `pairs` directly (`CitecheckCompleted` / `CitecheckFailed` / `CitecheckCancelled` webhooks). A runnable version is in [`examples/core/citecheck.ts`](examples/core/citecheck.ts).

## Quickstart — the canonical integration

Use `reviewAndWait` when you have a complete draft and want Lenz to extract statements and citations, run all applicable verifiers, and compute inline edit spans in one call. Compose `extract` and `checkAndWait` when your pipeline selects, filters, or batches statements itself:

```ts
import { Lenz, isFlagged, type Finding } from "lenz-io";

const client = new Lenz({ apiKey: "lenz_..." });

// 1. Extract checkable statements (1 check when >= 1 statement and uncached;
//    pass focus: "..." to narrow to specific topics, and language: "auto" to match input)
const out = await client.extract({ text: llmOutput, locate: true, language: "auto" });
const statements = out.statements ?? [];

// 2. Check statements in batches of up to 20 with adaptive fact verification
const findings: Finding[] = [];
for (let i = 0; i < statements.length; i += 20) {
  const batch = await client.checkAndWait({
    verifier: "fact",
    items: statements.slice(i, i + 20),
    language: out.language,
    suggestEdits: true,
  });
  findings.push(...batch.findings);
}

// 3. Branch on finding.triage ("fix" | "review" | "ok" | "not_checked") via isFlagged():
//    block, apply rewrites, or route to your reviewers
for (const f of findings) {
  if (f.status === "failed") {
    console.warn("Check failed:", f.failure?.code, f.failure?.retryable);
    continue;
  }
  if (isFlagged(f)) {
    console.log(f.triage, f.verdict, f.confidence, f.statement);
    console.log("  Rationale:", f.rationale);
    if (f.suggestion?.rewrite) console.log("  Suggested rewrite:", f.suggestion.rewrite);
    if (f.fact?.url) console.log("  Full report:", f.fact.url);
  }
}
```

Runnable pipelines are in [`examples/core/quickstart.ts`](examples/core/quickstart.ts), [`examples/core/check.ts`](examples/core/check.ts), and [`examples/core/verify-llm-output.ts`](examples/core/verify-llm-output.ts).

### Legacy `assess` and `verify` notes

Existing code calling `assess` (`POST /api/v1/assess`) and `verify` / `verifyBatch` (`POST /api/v1/verify*`) continues to work unchanged:

- `assess({ claims })` takes up to 20 claims per call and returns one `AssessClaim` row per item in input order (`status === "failed"` carries `failure.code`, `failure.retryable`, `failure.hint`, and costs 0 checks). `assess({ claim })` extracts and assesses up to 20 claims from one text at 1 check each, listing any remainder in `more_claims` (unchecked, 0 checks). `suggestRewrite: true` populates `suggested_rewrite` on high-confidence `False` / `Mostly False` rows at no extra check. Each row also carries `rationale` and `searched_pages` (`{ title, url }[]`; `dissent` is deprecated and always `null`).
- Verdict cache hits within your account (**24 hours** default, **1 hour** for time-sensitive statements) cost **0 checks** across `check`, `review`, `assess`, and `verify` alike (except when minting a new warranty certificate).

## How verification works

A `fact` check runs four stages across multiple models from independent vendors:

`Framing → Research → Panel Review → Conclusion`

1. **Framing** — rewrites the input as a precise, falsifiable statement so the system evaluates what is actually asserted.
2. **Research** — queries primary web, academic, legal, financial, and statistical sources and selects evidence for authority, recency, and relevance rather than model memory.
3. **Panel Review** — three independent reviewers on models from different vendors score the same verified evidence on source quality, evidence fit, and claim precision (adding tie-breaker seats when the panel splits). Disagreement is preserved in the trace rather than averaged away.
4. **Conclusion** — synthesizes the evidence and reviewer scores into a verdict, confidence band, rationale, citations, and (when a full report is generated) an auditable trace at `finding.fact.url` (`https://lenz.io/workbench/<id>`).

In `/review` and `/check` (`verifier: "fact"`), every factual statement runs through the same `fact` verifier at 1 check per statement.

## Quickstart demo

```ts
import { Lenz } from "lenz-io";

const client = new Lenz({ apiKey: "lenz_..." });

const res = await client.checkAndWait({
  verifier: "fact",
  items: ["Sharks don't get cancer"],
});
const f = res.findings[0]!;
console.log(f.verdict, f.confidence, f.rationale);
// Inaccurate high ...

for (const source of (f.fact?.sources ?? []).slice(0, 3)) {
  console.log(" -", source.title, source.url);
}
```

Repeated checks of the same statement on your account hit your per-account verdict cache (**24 hours** default, **1 hour** for time-sensitive statements) and return near-instantly at **0 checks**. Use webhooks for production async flows.

> **Get your webhook secret here →** [lenz.io/api-credentials](https://lenz.io/api-credentials)

## What you get on the client

Inputs are camelCase; outputs keep the API's names. (The 2.x snake_case
inputs, `source_url` / `webhook_url` on a batch item and `cited_title` /
`cited_authors` / `cited_year` / `cited_journal` on a citation pair, still
work and are deprecated. A citation pair's own enumerable keys are read, as
when it is serialized. Giving both spellings of a field with different values
throws the local argument error (`LenzValidationError`) naming both before anything is sent.)

- **`client.review({ text, verifiers, maxChecks, suggestEdits, ... })`** / **`client.reviewAndWait(...)`** → `ReviewStarted` / `ReviewFull`. Review plain text (up to 150,000 chars) or a public `http(s)` URL across `fact`, `citation`, `math`, `logic`, and `reference` verifiers (pass `verifiers` to run a subset); returns `result`, `findings[]`, `stats`, `warnings[]`, `unchecked[]`, and `suggestion` (`rewrite` and `edits`).
- **`client.reviewFile(file, { verifiers, ... })`** / **`client.reviewFileAndWait(file, { verifiers, ... })`** → `ReviewStarted` / `ReviewFull`. Upload a `.docx`, `.pdf` (optional 1-indexed `startPage` / `endPage`), image (`.png`, `.jpg`, `.webp`), or audio recording (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) up to 10 MB, including `visual` checks on `.docx` / `.pdf` figures and tables. Pass `verifiers` to run a subset.
- **`client.continueReview(reviewId, { itemIds, verifiers, maxChecks })`** / **`client.continueReviewAndWait(...)`** → `ReviewFull | ReviewContinueAccepted` / `ReviewFull`. Check what a finished review left open: `unchecked[]` items, unbilled failed findings, and verifiers in `pending_verifiers`.
- **`client.getReview(reviewId, { triage, runId })`**, **`client.waitForReview(reviewId)`**, **`client.listReviews({ page, pageSize, status, createdAfter })`** / **`client.listAllReviews({ pageSize, status, createdAfter })`**, **`client.exportReview(reviewId, { format })`**, **`client.cancelReview(reviewId, { runId })`**, **`client.deleteReview(reviewId)`** → retrieve, filter and paginate, export (`.docx` or `.pdf`), stop, or delete reviews.
- **`client.extract({ text, focus, locate, language })`** → `ExtractedClaims` (`statements[]`). Costs 1 check per uncached call returning ≥1 statement (0 checks when empty or cached), capped at 1,000 calls/account/day. `text` can be prose or a single public `http(s)` URL (web page, Google Doc, direct PDF URL, YouTube video, direct image, or direct audio). Waits up to 150s per attempt by default — see [Steering extract](#steering-extract).
- **`client.extractFile(file, options)`** → `ExtractedClaims` (`statements[]`). Same check pricing and 1,000/day cap (20 uploads/hour). Upload `.docx`, `.pdf` (optional `startPage` / `endPage`), `.png`, `.jpg`, `.webp`, `.mp3`, `.m4a`, `.wav`, `.ogg`, or `.webm` up to 10 MB.
- **`client.check({ verifier, items, context, excludeSources, ... })`** / **`client.checkAndWait(...)`** → `CheckResult` (`findings[]`). Run `fact` or `citation` on 1 to 20 items (`200` when synchronous, `202` queued when async). Read or stop async checks with **`client.getCheck(checkId)`** and **`client.cancelCheck(checkId)`**; list or delete checks with **`client.listChecks(...)`** and **`client.deleteCheck(checkId)`**.
- **`client.listCertificates(...)`** / **`client.getCertificate(certificateId)`** → list your warranty certificates, or download one by certificate id. See [Coverage reasons](#coverage-reasons).
- **`client.usage()`** → `Usage`. Your check balance (`credits.remaining`, `credits.extra`, `credits.resets_at`), per-action check prices (`costs`: 1 check per action across `fact`, `citation`, `math`, `visual`, `logic`, `reference`, and `extract`, plus legacy `verify` and `assess`), daily `extract` counter (`extract.calls_today`, `extract.daily_limit`), and `has_webhook_secret`. (Wire keys keep the `credits` name; `cost_options` is legacy `2026-05-13` only.) See [Checks](#checks).
- **Legacy methods (supported for backward compatibility):** `client.assess(...)`, `client.verify(...)`, `client.verifyAndWait(...)`, `client.wait(task)`, `client.verifyBatch(...)`, `client.verifyBatchAndWait(...)`, `client.select(taskId, ...)`, `client.getStatus(taskId)`, `client.cancel(taskId)`, `client.verifications.{list,listAll,get,getCertificate,delete}(...)`, `client.citecheck(...)`, `client.citecheckAndWait(...)`, `client.getCitecheck(citecheckId)`, and `client.cancelCitecheck(citecheckId)`. All API submissions default to `private` visibility (`unlisted` shares by link); verdict caches are strictly scoped per account.

## Polling without webhooks

Async calls (`review`, `check` when queued with `202`, `verify`, `citecheck`) return immediately with an id while the work runs on the server. You don't need webhooks to get the result — use the `*AndWait` helpers (`reviewAndWait`, `reviewFileAndWait`, `checkAndWait`, `verifyAndWait`, `citecheckAndWait`), or submit and poll separately:

```ts
// One-liner: submits and polls GET /checks/{id} until terminal when 202 queued:
const completed = await client.checkAndWait({
  verifier: "fact",
  items: ["Sharks don't get cancer"],
});

// Or submit first and poll GET /checks/{id} yourself:
let cur = await client.check({ verifier: "fact", items: ["Sharks don't get cancer"], wait: false });
while (cur.status === "queued" || cur.status === "running" || cur.status === "verifying") {
  await new Promise((r) => setTimeout(r, (cur.poll_after_seconds ?? 2) * 1000));
  cur = await client.getCheck(cur.check_id);
}

// Or submit a document review and poll GET /reviews/{id}:
const started = await client.review({ text: draft });
const review = await client.waitForReview(started.review_id);
```

To run several claims in parallel, submit a batch and wait on all of them.
`verifyBatchAndWait` returns one `BatchItemResult` per claim, in input order, and
never throws because a single claim failed — inspect each item's `status`:

```ts
const results = await client.verifyBatchAndWait({
  claims: [
    { text: "Sharks don't get cancer" },
    { text: "The Eiffel Tower is 330m tall", sourceUrl: "https://example.com/paris-guide" },
  ],
});
for (const r of results) {
  if (r.status === "completed") {
    console.log(r.claim, "→", r.verification!.verdict);
  } else {
    console.log(r.claim, "→", r.status); // needs_input | failed | timeout
  }
}
```

A `failed` item with no `status_detail` is one whose poll answered something
waiting will not change for that claim: the verification was removed under its
account's retention period (HTTP 410, see [Retention](#retention)), the task
was not found (404), or the answer came in another API version. Every other
failure carries a `status_detail`.

On legacy `/verify` tasks, `onProgress` fires once per poll while the pipeline is running — it takes the `taskId` as well, because the batch helper round-robins several ids in one loop:

```ts
await client.verifyAndWait(
  { claim: "Sharks don't get cancer" },
  { onProgress: (taskId, p) => console.log(`${p.step} — step ${p.index} of ${p.total}`) },
);
// framing — step 1 of 4
// research — step 2 of 4
// ...
```

`p.step` is one of `starting` / `framing` / `research` / `adjudication` (the wire step name for Panel Review) / `conclusion` across the four-stage pipeline (legacy records may also report `debate`; always read `p.total` from the payload). `p.index` is stage **position**, not elapsed work — the stages are uneven, so a bar driven by it sits on `research` for roughly half the run. A throw inside your callback never breaks the poll.

Every waiter takes its wait options as the second argument:

```ts
await client.reviewAndWait({ text: draft }, { timeoutMs: 600_000, onUpdate });
await client.checkAndWait({ verifier: "fact", items }, { timeoutMs: 600_000, onUpdate });
await client.wait(task, { timeoutMs: 180_000, onProgress });
await client.verifyAndWait({ claim }, { timeoutMs: 180_000, onProgress });
await client.verifyBatchAndWait({ claims }, { timeoutMs: 180_000, onProgress });
await client.citecheckAndWait({ text: draft }, { timeoutMs: 600_000, onUpdate });
```

`timeoutMs` is the wait's deadline: 10 minutes by default for `reviewAndWait`, `checkAndWait`, and `citecheckAndWait`, and 300 s for `verifyAndWait` / `wait`. Every wait starts it after the submit (review and citation waits since 3.0; before, their budget included the submit). With `0` or less a wait submits normally and polls once.
The verification waits call `onProgress(taskId, progress)`; review, check, and citation waits call `onUpdate(body)` with the whole changed body. Passing `timeoutMs` / `onProgress` inside the `verifyAndWait` / `verifyBatchAndWait` input, as 2.x did, still works and is deprecated; when both are given, the second argument wins field by field.

Prefer **webhooks** for production async flows (no long-lived HTTP connection); prefer **polling** for scripts and request/response handlers where awaiting is fine. For full control over the loop, call `getReview(reviewId)`, `getCheck(checkId)`, or `getStatus(taskId)` yourself — each is a single non-blocking poll. A `completed` status always carries its `result`: one that does not (the API never sends it; an expired verification answers 410 instead) throws `LenzInvalidResponseError` with the answer's status, headers and body (since 3.2), as the waits do.

## Stopping a run

Stop a run you no longer need: one cancel call per resource. None sends a
body or an `Idempotency-Key`; cancelling is safe to repeat, so a failed attempt
is retried like any other request.

```ts
const review = await client.cancelReview(reviewId); // the review, as getReview returns it
await client.cancelReview(reviewId, { runId }); // only this run, e.g. a continuation's run_id
const check = await client.cancelCheck(checkId); // the check, as getCheck returns it
```

- **`cancelReview(reviewId)`** stops the review and any running verification tasks it started, returning the full view with `status: "cancelled"`; a review that had already finished, with no active continuation, is returned unchanged. Pass `runId` to cancel only that run (the review itself, or a continuation's `run_id`), so a delayed retry never stops a newer continuation. When a continuation is cancelled on a finished review, the review's `status` stays as it was and `continuation.status` becomes `"cancelled"`. A review's internal verification tasks cannot be cancelled on their own: `cancel` on one throws a `LenzError` with `statusCode` 409 and `code` `"use_review_cancel"` (not retryable). Cancel the review instead.
- **`cancelCheck(checkId)`** stops an in-flight `/check` run and returns the `CheckResult` (`status: "cancelled"`, or the terminal status it had already reached).
- **`cancelCitecheck(citecheckId)`** does the same for a standalone citation check.
- **`cancel(taskId)`** stops a legacy `/verify` run (`cancelled: true` with `status: "cancelled"`, or `cancelled: false` if it had already finished). A cancelled verification is not charged and saves nothing.

A cancelled review, continuation, `/check` run, or citation check is charged only for the findings or citations completed before cancellation; the rest is refunded or never charged.

An unknown id, another account's, or (for `cancel`) the task of a run started
on the website throws `LenzNotFoundError` (404); a purged review or check
throws `LenzGoneError` (410). An empty id, `.` or `..` throws before any request
is sent.

### Aborting a call

Every method takes a `signal` (see [Configuration](#configuration)). When it
fires, the call stops where it is (a request, a retry sleep, a poll, the items
of a `listAll`) and throws `LenzAbortError`:

```ts
import { LenzAbortError } from "lenz-io";

try {
  await client.checkAndWait({ verifier: "fact", items }, { signal: AbortSignal.timeout(60_000) });
} catch (e) {
  if (e instanceof LenzAbortError && e.checkId) await client.cancelCheck(e.checkId);
  else throw e;
}
```

- `LenzAbortError` is not a `LenzError` (an abort is your decision, not an API
  answer), its `name` is `"AbortError"`, and its `cause` is the signal's
  `reason` (a `TimeoutError` for `AbortSignal.timeout(ms)`, which bounds a
  whole call, retries and polls included).
- **Nothing is cancelled on the server** unless a wait asks for it with
  `cancelOnAbort: true` (below). Work the server accepted keeps running and is
  charged if it completes. Stop it with `cancelReview`, `cancelCheck`,
  `cancelCitecheck`, or `cancel`, as above.
- It carries what the call knew: `idempotencyKey` when the request was keyed
  (resend with it to get the same answer, or the submit's receipt, back
  instead of starting the work again), and once the work was accepted,
  `reviewId`, `checkId`, `citecheckId`, or `taskId` / `batchId` / `taskIds`
  (every accepted task, in input order).
- A client copy made with a signal (`withOptions({ signal })`) is dead once the
  signal fires: every later call on it throws `LenzAbortError`. Make such a
  copy per request, and cancel through the client you made it from.

### Cancel the run when the caller goes away

The waits (`reviewAndWait`, `reviewFileAndWait`, `continueReviewAndWait`, `checkAndWait`, `wait`, `verifyAndWait`, `verifyBatchAndWait`,
`citecheckAndWait`) take `cancelOnAbort: true` (default `false`).
When the signal fires after the run was accepted, the wait sends the matching
cancel itself (`cancelReview`, `cancelCheck`, `cancel`, or `cancelCitecheck`), then throws the same `LenzAbortError`:

```ts
export async function POST(request: Request): Promise<Response> {
  const { text } = (await request.json()) as { text: string };
  const review = await client.reviewAndWait(
    { text },
    { signal: request.signal, cancelOnAbort: true },
  );
  return Response.json(review);
}
```

- The signal must fire when your caller goes away. Where your framework hands
  you a `Request` whose `signal` fires on a client disconnect (Bun does),
  pass `request.signal`. On Cloudflare Workers, `request.signal` needs the
  `enable_request_signal` compatibility flag, and a disconnect may end the
  invocation before the cancel leaves: send the cancel yourself inside
  `ctx.waitUntil`, or do not rely on this. Express has no `request.signal`:
  make an `AbortController`, call `controller.abort()` on `res.on("close", …)`
  when `!res.writableFinished`, and pass `controller.signal`.
- The cancel is `cancel` for a verification (one per task a batch accepted and
  not yet seen to end, sent concurrently), `cancelReview` for a review (with
  the continuation's `runId` in `continueReviewAndWait`, so only that run stops) and
  `cancelCitecheck` for a citation check. It is best effort: one attempt each,
  no retry, all within 5 s, after which the abort is thrown whatever the
  cancels did. So the abort is thrown up to 5 s after the signal fires: with
  `AbortSignal.timeout(ms)`, the call can overrun `ms` by up to 5 s.
- A cancel that fails, times out, or finds the run already ended is reported
  to the client's `logger.warn` with the job id only, never thrown. Without a
  logger it is silent.
- What is charged: a cancelled verification is not charged; a cancelled review
  or citation check is still charged for what it had delivered (only the rest
  is refunded); a run that completed before the cancel reached it is billed as
  a completed run.
- An abort during the submit has nothing to cancel: resend with the error's
  `idempotencyKey` to find the run, as above. A `*AndWait` called with a
  signal that has already fired sends nothing; `wait(taskId, …)` already has
  the id, so it sends the cancel, then throws with `taskId`.
- The wait's own `timeoutMs` running out is not an abort and never cancels the
  run. A signal you pass, `AbortSignal.timeout(ms)` included, is an abort.
- It is an option of one wait, not of `withOptions` (which throws if given
  `true`): a copy's `signal` firing cancels the run only for the waits called
  with `cancelOnAbort: true`.

## Response shape — the unified vocabulary

### Canonical `Finding` (`review.findings` and `check.findings`)

`/review` and `/check` share the unified `Finding` shape across all six verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`):

| Field          | Type                                  | Notes                                                                                                                                                                                                                                                                                                                      |
| -------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index`        | `number`                              | 0-based position of this finding in the returned `findings` array.                                                                                                                                                                                                                                                         |
| `item_id`      | `string \| null \| undefined`         | Stable opaque identifier (`itm_...`) within the parent review. Pass in `itemIds` on `continueReview` to retry a failed item that was not charged.                                                                                                                                                                          |
| `review_index` | `number \| undefined`                 | Deprecated: use `item_id` with `continueReview`. 0-based index within the parent review for this verifier. Absent on payloads from older servers.                                                                                                                                                                          |
| `verifier`     | `VerifierKind`                        | `"fact"` \| `"citation"` \| `"math"` \| `"visual"` \| `"logic"` \| `"reference"`.                                                                                                                                                                                                                                          |
| `status`       | `FindingStatus`                       | `"completed"` \| `"failed"`.                                                                                                                                                                                                                                                                                               |
| `triage`       | `FindingTriage \| null \| undefined`  | Server-classified action bucket: `"fix"` \| `"review"` \| `"ok"` \| `"not_checked"` (replaces deprecated `is_issue`; use `isFlagged(f)` to honor `triage` while falling back to `is_issue` on older payloads).                                                                                                             |
| `statement`    | `string \| null`                      | Statement text evaluated by the verifier.                                                                                                                                                                                                                                                                                  |
| `positions`    | `Position[] \| null`                  | Code-point spans `{ start, end, text }` in the draft.                                                                                                                                                                                                                                                                      |
| `verdict`      | `FindingVerdict \| null`              | Accuracy verifiers (`fact`, `math`, `visual`, `logic`, `reference`): `"Accurate"` \| `"Mostly accurate"` \| `"Mixed"` \| `"Mostly inaccurate"` \| `"Inaccurate"` \| `"No Public Record"`. Citation verifier (`citation`): `"Supported"` \| `"Partly supported"` \| `"Contradicted"` \| `"Unsupported"` \| `"Not checked"`. |
| `confidence`   | `"high" \| "medium" \| "low" \| null` | Categorical confidence band (`null` on `citation` or failed findings).                                                                                                                                                                                                                                                     |
| `rationale`    | `string \| null`                      | 1–2 sentence explanation leading with the specific fact, figure, date, or source finding.                                                                                                                                                                                                                                  |
| `suggestion`   | `Suggestion \| null`                  | `{ rewrite, edits }` when a correction was generated.                                                                                                                                                                                                                                                                      |
| `fact`         | `FactFindingDetail \| null`           | On `verifier === "fact"`: `{ sources, url, coverage }`; `null` on other verifiers.                                                                                                                                                                                                                                         |
| `citation`     | `CitationFindingDetail \| null`       | On `verifier === "citation"`: `{ cited, source, reason, snippet, missing_quote, registry, hint }`; `null` on other verifiers.                                                                                                                                                                                              |
| `failure`      | `Failure \| null`                     | Populated when `status === "failed"` (`code`, `detail`, `retryable`, `hint`).                                                                                                                                                                                                                                              |

### Legacy claim-shaped responses (`/verify`, `/assess`, `/verifications`)

Legacy claim endpoints, database storage, and Covered Verification legal terms (`/warranty`) keep the six-value legacy wire enum:

| Field        | Type             | Notes                                                                                                        |
| ------------ | ---------------- | ------------------------------------------------------------------------------------------------------------ |
| `claim`      | `string`         | The framed claim text.                                                                                       |
| `verdict`    | `string`         | `"True"` \| `"Mostly True"` \| `"Mixed"` \| `"Mostly False"` \| `"False"` \| `"No Public Record"`.           |
| `confidence` | `string`         | Categorical: `"high"` \| `"medium"` \| `"low"`.                                                              |
| `lenz_score` | `number \| null` | Integer 1–10 (full `/verify` reports and list endpoints; `assess` omits it); `null` on `"No Public Record"`. |
| `url`        | `string \| null` | The address of the report on lenz.io (`/workbench/<id>`), or `null` when there is no page.                   |

`"Error"` is not a verification verdict. It is the placeholder a failed `assess`
row carries for 2.x code (read the row's `status` and `failure`; see the
`legacyAliases` table). The `"Error"` value is deprecated and will be removed
in a future major release: read a failed row from `status === "failed"`
and its `failure` block (`code`, `retryable`).

#### No Public Record

A fact check can finish when no public record in the evidence settles the statement. It still
**completes** (`status: "completed"`), with `verdict: "No Public Record"`, no
score (`lenz_score: null` on `/verify`), and a `confidence` band string (`"medium"` or `"low"` on initial triage; `suggestion` / `suggested_rewrite` is `null`). It is an answer, not an error — and it does not make the statement false. On legacy `/verify` responses, `VerificationVerdict` names the six values, `Verdict` adds the deprecated `"Error"`, and `VerdictLabel` stays the five scored labels:

```ts
import { isNoPublicRecord } from "lenz-io";

const check = await client.checkAndWait({ verifier: "fact", items: [statement] });
const finding = check.findings[0];
if (isNoPublicRecord(finding)) {
  console.log("No public record of this:", finding?.rationale); // not an error, triage is "review"
} else {
  console.log(finding?.verdict, finding?.confidence);
}
```

In `/review` and `/check`, `"No Public Record"` is triaged as `triage: "review"` (so a gate on `result === "clean"` never silently passes an unconfirmed factual assertion). A check whose reviewers did not reach an answer due to provider exhaustion is a failed finding (`status: "failed"`, `failure.code: "upstream_unavailable"`, `retryable: true`, 0 checks charged), never `"No Public Record"`.

### Newer field names

Since 3.0 the SDK asks for API version `2026-10-11` (`X-Lenz-API-Version`) and reads that canonical shape (webhooks of both shapes are still parsed). Responses carry the newer fields alongside deprecated compat fields so existing callers keep compiling:

| Read this                                                                                                        | Instead of (deprecated)                                              |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `review` / `check` → `result` (`clean` \| `needs_review` \| `issues_found` \| `incomplete` \| `unchecked`)       | `outcome`                                                            |
| `finding.triage` (`fix` \| `review` \| `ok` \| `not_checked`) or `isFlagged(finding)`                            | `finding.is_issue`                                                   |
| `review` / `check` → `stats` (`triage`, `completed`, `failed`, `unchecked`, `sources`, `domains`) and `warnings` | `summary`, `stats.checked`, `stats.issues`                           |
| `getReview(id, { triage: ["fix", "review"] })` (add `"not_checked"` to include failed findings)                  | `getReview(id, { view: "issues" })`                                  |
| `review` / `check` → `findings` (`Finding[]`)                                                                    | `issues`, `claims`, `citations`, `citation_issues`                   |
| `review` → `unchecked` (`UncheckedItem[]`)                                                                       | `more_claims`, `more_claim_locations`, `more_citations`              |
| `continueReview(id, { itemIds })`, with `item_id` from `unchecked` or failed `findings`                          | `check` inputs `reviewId`, `items[].reviewIndex`, `items[].citation` |
| `review` input `maxChecks` (`>= 1`, omit to check all)                                                           | `escalate`, `maxAssessments`, `maxVerifications`, `maxCitations`     |
| `check` input `suggestEdits`                                                                                     | `suggestRewrite`                                                     |
| `extract` → `statements` (`[{ statement, positions }]`)                                                          | `claims`, `claim`, `identified_claims`, `locations`                  |
| `finding.status` / `assess` row `status` (`completed` \| `failed`)                                               | `verdict === "Error"`                                                |
| `failure` (`code`, `detail`, `hint`, ...)                                                                        | `error`, `error_code`, `failure_reason`, row `hint`                  |
| `completed_at` on a verification                                                                                 | `modified_at` (set only on a later calendar day)                     |
| `claim_limit_exceeded`, `citation_limit_exceeded`                                                                | `claim_limit_reached`, `citation_limit_reached`                      |

A failure's `code` says `no_checkable_claim` where the 2.x fields say `not_a_claim` (`verify`, `extract`) or `no_claim` (`assess`, `review`). `extract`'s `status` keeps reading `not_a_claim` under `legacyAliases: true` (`no_checkable_claim` with `legacyAliases: false`).

### Coverage reasons

On an eligible business plan (`Pro` or `Scale`; see full warranty terms and conditions at [lenz.io/warranty](https://lenz.io/warranty)), completed fact checks return warranty status for the owning account:

- **`finding.fact.coverage`** (`Coverage | null | undefined`) on completed `fact` findings in `POST /api/v1/check`, `GET /api/v1/checks/{check_id}`, `GET /api/v1/reviews/{review_id}`, and the `review.completed` / `check.completed` webhooks (`null` or absent for non-owners reading a shared review; never present on `citation`, `math`, `visual`, `logic`, or `reference` findings).
- **`verification.coverage`** on legacy `/verify` responses (`verifyAndWait`, `verifications.get`, `verification.completed`).

Completed fact checks — whether settled directly or escalated through the full four-stage pipeline — can issue a signed warranty certificate when all gate conditions are met (paid `Pro` or `Scale` plan, `Accurate` / `Inaccurate` — legal enum `True` / `False` — at high confidence, at least three distinct source domains, a majority of voting reviewers citing verified sources, no `suppliedSources`, no degradation, and non-zero retention). Download the signed certificate directly from `coverage.certificate_url`, or via `client.getCertificate(certificateId)` (find ids with `client.listCertificates(...)`; on a legacy `/verify` verification id, use `client.verifications.getCertificate(verificationId)`), and check the record offline without Lenz.

When `coverage.status` is `"uncovered"`, `coverage.reasons` lists why from the closed `CoverageReason` set: `plan`, `account`, `verdict`, `quality`, `withdrawn`, `issue_failed` (plus `depth` on historical records predating unified fact-check coverage). `account` means certificate issuance is turned off on the account; checks that already hold a certificate keep it.

### Suggested rewrite

Pass `suggestEdits: true` to `/review` or `/check` to get proposed corrections on `finding.suggestion`: `suggestion.rewrite` carries the standalone corrected statement, and `suggestion.edits` carries minimal code-point span replacements on `/review` and on `/check` calls linked to a review with `reviewId`. On legacy `/verify` responses, `verification.suggested_rewrite` carries the standalone rewrite (`assess` rows carry `row.suggested_rewrite` when `suggestRewrite: true`). Rewrites are not verified themselves: review them or run them through `client.checkAndWait({ verifier: "fact", items: [rewrite] })` before publishing.

### Webhooks

Lenz signs each delivery with HMAC-SHA256 over the raw body. `LenzWebhooks`
verifies the signature, rejects a payload outside the replay window, and
returns a typed event. Two ways to call it, by runtime:

- **`await webhooks.unwrap(request)`** takes a standard `Request` and verifies
  with WebCrypto. Use it on Cloudflare Workers, Deno, Bun, Vercel Edge,
  Next.js route handlers, Hono, and any other framework that gives you a
  `Request`. It needs no Node built-in. `await webhooks.parseAsync(rawBody,
headers)` is the same for a framework that hands you the body (a string or
  bytes) and the headers instead.
- **`webhooks.parse(rawBody, headers)`** is synchronous and uses Node's
  `crypto`. Use it on Node servers that give you the raw body (Express with
  `express.raw`). On a runtime without Node's `crypto` it throws an error that
  points you to `unwrap`.

Both throw the same `LenzWebhookSignatureError` for a missing or wrong
signature, a body that is not a JSON object, or a stale `delivered_at`.

```ts
// Next.js: app/api/lenz-webhook/route.ts
import { LenzWebhooks } from "lenz-io";

export async function POST(request: Request) {
  // Built inside the handler: `next build` imports this module without the secret.
  const webhooks = new LenzWebhooks({ secret: process.env.LENZ_WEBHOOK_SECRET! });
  const event = await webhooks.unwrap(request); // throws LenzWebhookSignatureError
  // ...handle the event (below)...
  return Response.json({ received: "ok" });
}
```

```ts
// Hono, on Workers, Deno or Bun
app.post("/webhook", async (c) => {
  const event = await new LenzWebhooks({ secret: c.env.LENZ_WEBHOOK_SECRET }).unwrap(c.req.raw);
  // ...
  return c.json({ received: "ok" });
});
```

Do not read the body (`request.json()`, `request.text()`) before `unwrap`: the
signature covers the exact bytes sent, and a body can be read once.

Handling the event, here on Node with Express:

```ts
import { LenzWebhooks, isEvent, isFlagged } from "lenz-io";

const webhooks = new LenzWebhooks({ secret: "whsec_..." });

// In your Express handler (use express.raw() to get rawBody as Buffer):
app.post("/lenz-webhook", express.raw({ type: "application/json" }), (req, res) => {
  const event = webhooks.parse(req.body, req.headers as Record<string, string>);
  // isEvent narrows on the event name AND the member it promises, so a
  // malformed payload under a known name is never taken for a real one.
  if (isEvent(event, "review.completed")) {
    // Dedupe on eventId: a retry of the same delivery keeps it.
    // Guard `findings ?? []` in case an older pre-findings delivery arrives.
    if (!alreadyHandled(event.eventId)) {
      for (const f of event.review.findings ?? []) {
        if (isFlagged(f)) {
          flagIssue(f.statement, f.verdict, f.suggestion?.rewrite ?? null);
        }
      }
    }
  } else if (isEvent(event, "review.continuation.completed")) {
    if (!alreadyHandled(event.eventId)) {
      // event.review is the full review, earlier findings included: match on f.item_id.
      const flagged = (event.review.findings ?? []).filter(isFlagged);
      console.log(event.reviewId, event.runId, event.review.result, flagged.length);
    }
  } else if (isEvent(event, "review.continuation.failed")) {
    logPermanentFailure(event.runId, event.continuation.failure?.code);
  } else if (isEvent(event, "review.continuation.cancelled")) {
    markCancelled(event.runId);
  } else if (isEvent(event, "check.completed")) {
    if (!alreadyHandled(event.eventId)) {
      for (const f of event.check.findings) {
        if (isFlagged(f)) {
          flagIssue(f.statement, f.verdict, f.suggestion?.rewrite ?? null);
        }
      }
    }
  } else if (isEvent(event, "check.failed")) {
    if (event.check.failure?.retryable) {
      resubmitLater(event.checkId);
    } else {
      logPermanentFailure(event.checkId, event.check.failure?.code);
    }
  } else if (isEvent(event, "check.cancelled")) {
    markCancelled(event.checkId);
  } else if (isEvent(event, "certificate.timestamped")) {
    // Fires once the qualified RFC 3161 timestamp lands on a warranty certificate.
    // Pipelines that require warranty cover in force before publishing gate on
    // this event (carries event.coverage, e.g. event.coverage.certificate_id).
    recordTimestampedCertificate(event.certificateId ?? event.coverage.certificate_id);
  } else if (isEvent(event, "certificate.withdrawn")) {
    markCertificateWithdrawn(event.certificateId ?? event.coverage.certificate_id);
  } else if (isEvent(event, "verification.completed")) {
    const r = event.verification.result;
    // r.verdict, r.lenz_score, r.confidence, ...
  } else if (isEvent(event, "verification.needs_input")) {
    // …surface candidate claims, call client.select(taskId, ...) to resolve
  } else if (isEvent(event, "verification.failed")) {
    // failure.code is WHERE the pipeline stopped; failure_class is WHY
    // (closed set) and retryable tells you what to do about it.
    if (event.failure?.retryable) {
      resubmitLater(event.taskId); // transient provider outage
    } else {
      logPermanentFailure(event.taskId, event.failure?.code);
    }
  } else if (isEvent(event, "verification.cancelled")) {
    markCancelled(event.taskId);
  } else if (isEvent(event, "citecheck.completed")) {
    for (const c of event.citecheck.citation_issues) flagCitation(c);
  }
  // Any other event (one you do not recognise, or a malformed one): ignore
  // it. New kinds are added without a major release.
  res.status(200).send();
});
```

Supported webhook events mapped by `LenzWebhooks` and `isEvent`:

- **`review.completed`**, **`review.failed`**, **`review.cancelled`** (`ReviewCompleted`, `ReviewFailed`, `ReviewCancelled`) — carry `reviewId`, `eventId`, and the full `review` (`ReviewFull`, as `client.getReview` returns it). Fact checks inside a review fire no separate `verification.*` events.
- **`review.continuation.completed`**, **`review.continuation.failed`**, **`review.continuation.cancelled`** (`ReviewContinuationCompleted`, `ReviewContinuationFailed`, `ReviewContinuationCancelled`) — fire once when a continuation ends. Carry `reviewId`, `runId`, `eventId`, `continuation` (`ReviewContinuation`), and the full `review` (`ReviewFull`). They go to the original review's webhook URL.
- **`check.completed`**, **`check.failed`**, **`check.cancelled`** (`CheckCompleted`, `CheckFailed`, `CheckCancelled`) — carry `checkId`, `eventId`, and the full `check` (`CheckResult`, as `client.getCheck` returns it).
- **`certificate.timestamped`** (`CertificateTimestamped`) — fires when the qualified RFC 3161 timestamp anchor lands on a warranty certificate. Carries `coverage` (`Coverage`, including `certificate_id` and `certificate_url`) rather than a verification result. Because the warranty terms ([lenz.io/warranty](https://lenz.io/warranty)) require the certificate's timestamp to precede publication or delivery, automated publishing pipelines that rely on warranty cover should gate publication on `certificate.timestamped` rather than `completed`.
- **`certificate.withdrawn`** (`CertificateWithdrawn`) — fires when a warranty certificate is withdrawn.
- **Legacy events:** `verification.completed`, `verification.failed`, `verification.cancelled`, `verification.needs_input`, and `citecheck.completed`, `citecheck.failed`, `citecheck.cancelled`.

Dedupe deliveries on `eventId`, which stays stable across retries while `attempt` increments.

See [`examples/core/nextjs-webhook.ts`](examples/core/nextjs-webhook.ts) (Next.js),
[`examples/core/hono-webhook.ts`](examples/core/hono-webhook.ts) (Hono) and
[`examples/core/express-webhook.ts`](examples/core/express-webhook.ts) (Express)
for runnable receivers, and [`examples/core/verify-llm-output.ts`](examples/core/verify-llm-output.ts)
for checking LLM output in batches.

## Checks

Every Lenz plan draws from a single check balance (**1 action = 1 check**). Note that JSON wire fields (`credits.charged`, `usage.credits`, `usage.costs`, `err.creditBalance`) retain the `credits` key names for backward compatibility:

| Action / Verifier                                                                     | Checks                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fact` (`check` / `checkAndWait`, `review` fact statements, legacy `verify`/`assess`) | **1 check** per statement, whether or not an issue is found (failed rows cost **0 checks**)                                                                                                                               |
| `citation` (`check` / `checkAndWait`, `review` citations, legacy `citecheck`)         | **1 check** per checked citation, whether or not an issue is found (unreadable/unchecked sources, cached judgments and failed rows cost **0 checks**)                                                                     |
| `math`, `logic` (standalone `check` / `checkAndWait`)                                 | **1 check** per item, whether or not an issue is found (failed rows cost **0 checks**)                                                                                                                                    |
| `math`, `visual`, `logic`, `reference` (inside `review` / `reviewFile`)               | **0 checks** when clean (pass silently, no finding emitted); **1 check** per surfaced issue (`triage: "fix"` or `"review"`). `visual` and `reference` run inside `review` / `reviewFile`; standalone `check` rejects them |
| `extract` / `extractFile` (standalone)                                                | **1 check** per uncached call returning ≥1 statement (**0 checks** when 0 statements are found or cached; bounded by 1,000 calls/account/day; extraction inside `review` has no separate extraction fee)                  |
| Per-account cache hit (`24h` default, `1h` time-sensitive)                            | **0 checks** (except when minting a new warranty certificate on an eligible business plan)                                                                                                                                |

```ts
const u = await client.usage();

u.credits.remaining; // 1185 — checks remaining in the account's balance (wire key: credits)
u.credits.extra; // 120 — the non-expiring part (signup/invitation grants and top-ups)
u.credits.resets_at; // when the monthly allowance refills, or null

u.costs["fact"]; // 1 check per fact check
u.costs["citation"]; // 1 check per checked citation
u.costs["math"]; // 1 check per standalone /check item; inside /review, 1 per surfaced issue
u.costs["extract"]; // 1 check per uncached /extract returning >= 1 statement

u.extract.calls_today; // daily /extract call counter
u.extract.daily_limit; // 1000 calls/account/day
```

Read `costs` as a map rather than destructuring fixed keys: new capability keys appear without an SDK release.

On canonical API version `2026-10-11`, the server omits the legacy `cost_options` field (`usage()` fills `cost_options: {}` only when `legacyAliases: true`, the 3.x default, and leaves it `undefined` when `legacyAliases: false`). Legacy fields `credits.bonus` (alias of `credits.extra`), `quota_resets_at`, and the projected `verify` / `assess` blocks are likewise populated by `usage()` under `legacyAliases: true` for 2.x/3.x callers.

## Errors

Every error subclass is typed and carries a `requestId` you can quote on
support tickets, and `retryable`: `true` when sending the same request again
later can succeed (a network failure, a transport timeout, a 429, a 5xx, a
409 `idempotency_conflict` or `verification_not_ready`), `false` when it
cannot (any other 4xx), `null` when unknown.

An error from a call that sent an `Idempotency-Key` carries it as
`idempotencyKey` (`undefined` otherwise). Sending the same request again is
safe only with that key: pass `idempotencyKey: exc.idempotencyKey` back. A
plain new call mints a new key, and if the first one reached the server, the
work runs (and is charged) twice.

```ts
import {
  LenzAuthError,
  LenzConnectionError,
  LenzNotFoundError,
  LenzQuotaExceededError,
  LenzRateLimitError,
  LenzUpstreamUnavailableError,
  LenzValidationError,
} from "lenz-io";

try {
  await client.checkAndWait({ verifier: "fact", items: ["..."] });
} catch (exc) {
  if (exc instanceof LenzQuotaExceededError) {
    // HTTP 402. Out of checks — retrying will not clear it.
    console.error(exc.remaining); // 0 checks left, or null if unreported
    console.error(exc.creditBalance); // 0 checks held in the balance (wire field: credits_remaining), or null
    console.error(exc.cost); // 1 — checks this call would have taken
    console.error(exc.resetsAt); // "2027-01-01T00:00:00+00:00", or null
    console.error(exc.upgradeUrl); // https://lenz.io/plans
  } else if (exc instanceof LenzAuthError) {
    console.error(String(exc));
    // Unauthorized
    //   Cause:  Invalid api key
    //   Fix:    Your credential is missing, invalid or expired. Check the key you passed, or get a new one at https://lenz.io/api-credentials.
    //   Docs:   https://lenz.io/docs/auth
    //   Request ID: req_abc123
  } else if (exc instanceof LenzRateLimitError) {
    // Waits up to 60s are already retried for you, so reaching here means
    // either the ladder ran out or the wait is long. Don't sleep it — the
    // /extract daily cap can be hours away.
    scheduleRetryIn(exc.retryAfter);
  } else if (exc instanceof LenzValidationError) {
    for (const fieldErr of exc.errors) {
      console.error(fieldErr["loc"], fieldErr["msg"]);
    }
  } else if (exc instanceof LenzNotFoundError) {
    // HTTP 404: nothing with that id is visible to this key. Check the id;
    // retrying will not help.
  } else if (exc instanceof LenzConnectionError) {
    // No HTTP answer after the automatic retries: a network failure, or
    // (LenzRequestTimeoutError, a subclass) one attempt ran past timeoutMs.
    // exc.cause is the underlying fetch error. The request may have reached
    // the server: resend with the same key so it cannot run twice.
    await client.checkAndWait({
      verifier: "fact",
      items: ["..."],
      idempotencyKey: exc.idempotencyKey,
    });
  } else if (exc instanceof LenzUpstreamUnavailableError) {
    // HTTP 503, code "upstream_unavailable" (model/search providers
    // exhausted) or "capacity" (submissions shed at the door). Nothing was
    // charged. Waits up to 60s are already slept through by the automatic
    // retry ladder; reaching here means the server stated a longer one.
    scheduleRetryIn(exc.retryAfter ?? 90); // typically 90-120s
  } else {
    throw exc;
  }
}
```

A failed _verification_ (as opposed to a failed HTTP call) throws
`LenzPipelineError` from `verifyAndWait` / `wait`. Since 2.8.0 it carries
`failureClass` (closed set: `upstream_unavailable` | `invalid_input` |
`cancelled` | `internal`; `insufficient_evidence` only from API version
`2026-05-13`, since a run that finds no public record now completes as
`"No Public Record"`) and `retryable` — `true` means
a transient provider-side exhaustion where resubmitting the same claim is the
right move; older servers leave it `null`. A verification, review or citation
check cancelled elsewhere (the website's Stop button, another process) ends a
wait the same way: `failureClass` is `"cancelled"` and `retryable` is `false`.
Reading it with `getStatus` / `getReview` / `getCitecheck` returns the status
`"cancelled"` and does not throw.

### One failure vocabulary

On the `2026-10-11` shape (the one this SDK asks for), a failed `assess` row, a
failed review or citation check, their failed rows, and the HTTP bodies of
`/assess` and `/extract` name the failure with the same `code` set:
`no_checkable_claim`, `page_unreadable`, `upstream_unavailable`, `internal`,
`cancelled`, `no_citations` and `insufficient_credits`. `detail` says the cause
in a sentence; `failure_class` and `retryable` say whether sending it again can
help. Branch on `retryable` for that, and on the input codes
(`no_checkable_claim`, `page_unreadable`, `no_citations`) for what to tell the
person; fall through on a code you do not know.

| Where it used to read                                                   | It reads now                                                                                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `timeout` (an `assess` row, a review's assessment, a citation row)      | `upstream_unavailable`, retryable                                                           |
| `framing_failed` (an `assess` row, or its single-claim 502)             | `internal`, not retryable                                                                   |
| `assessment_failed` (a review)                                          | `upstream_unavailable` when every row ran out of time or a provider failed, else `internal` |
| `citation_check_failed`                                                 | `internal`                                                                                  |
| `invalid_input` on a review of a link                                   | `page_unreadable`                                                                           |
| `extraction_failed` (the 502 of `/extract`, and of its unreadable link) | `internal` (502); an unreadable link is a 422 `page_unreadable`                             |

The deprecated `error_code` of an `assess` row and of a review's assessment
carries the same code. A server still on the `2026-05-13` shape keeps the old
codes, and this SDK does not read its successful answers
(`LenzApiVersionError`).

**`/extract` and an unreadable link.** When `text` is one URL and the page
behind it cannot be read (a login wall, a missing page, too little text), the
call throws `LenzValidationError` (HTTP 422) with `code === "page_unreadable"`,
`retryable` `false` and `fix === "Paste the page's text instead."`. The same
link gives the same answer, so the SDK does not resend it. A page that could
not be reached right now stays a 503 `upstream_unavailable`. Work that failed
on our side is a 502 with `code === "internal"`.

**The transport stops on a 5xx that will not change.** The SDK retries a 5xx
with its backoff, except an answer in the `2026-10-11` shape that says sending
it again cannot succeed: a body with `retryable: false` or the code `internal`.
That throws on the first answer, with `retryable` `false` and a `fix` that says
so. A 5xx from a gateway or in another API version, and the generic 500, keep
their retries.

`LenzConnectionError` and `LenzUpstreamUnavailableError` are subclasses of
`LenzAPIError`, so a 2.x handler for it still catches them. A
`LenzRequestTimeoutError` (one HTTP attempt took too long) is not a
`LenzTimeoutError`, which means a wait (`wait`, `*AndWait`) reached its
deadline while the job kept running on the server: read it later, do not
resubmit it.

`wait`, `verifyAndWait` and `verifyBatchAndWait` stop at once when a poll
answers an error waiting cannot change: `wait` throws it (401, 403, 404,
`LenzApiVersionError`). In a batch, a 404 or an answer in another API version
for one claim makes that claim read `"failed"` while the others keep being
polled (since 3.2 the row's non-enumerable `error` holds that error, as it
does a `LenzGoneError` for a purged claim and a `LenzInvalidResponseError`
for an ended poll that could not be read; `undefined` on a run that failed on
the server, whose `status_detail` says why); a 401 or 403 is about the key, so `verifyBatchAndWait` throws it. A
5xx, a 429 or a network drop is polled through. No poll runs past the wait's
`timeoutMs`; once it is spent, the claims still running read `"timeout"`
(`wait` throws `LenzTimeoutError`).

A read of a verification removed under its account's retention period throws
`LenzGoneError` (HTTP 410, `code` `"purged"`, with `purgedAt`), and `wait` /
`verifyAndWait` stop on it instead of polling to the deadline. See
[Retention](#retention).

A successful response (status below 400) that names an API version other
than `2026-10-11` in its `X-Lenz-API-Version` header (for example
`2026-05-13`, as an older stored replay of an idempotent call can) is not
parsed: the call throws `LenzApiVersionError` with `servedVersion` (the
version named), `expectedVersion` (`"2026-10-11"`, both since 3.2),
`apiVersion` (the same as `servedVersion`), `statusCode` and `body` (as sent);
its message names the version the API answered. If it persists, contact
support with the request id; lenz-io 2.x reads both versions. An idempotent
request first sent with 2.x (before lenz.io served `2026-10-11`) and replayed
with the same key is answered this way: finish such work with 2.x, and never
change the key to get past it, which would run the call again. A response with
no such header is not checked, and neither are webhook events.

An **error** response (400 or above) in another version throws its own error,
the one its status and body call for (a `LenzQuotaExceededError` with its
balance, a `LenzRateLimitError` with its `retryAfter`, ...), retried like any
other, with the version it named in `servedVersion` (since 3.2; 3.0 and 3.1
threw `LenzApiVersionError` for it, hiding the balance or the wait).
`verifications.delete` still throws a 404 in another version rather than
reading it as already deleted.

**`body` and `code`.** `err.body` is the parsed JSON body of the error
response exactly as sent (`null` or `{}` when there was none): the source of
truth, every other field is read from it. `err.code` is the server's
machine-readable code, `""` when there is none. By default it is the code
lenz-io 2.x reported for that call, which left some codes out (`not_found`,
`not_authenticated` on the review calls, ...) and renamed a few (a blank
`assess` item reads `blank_item`). On a client made with
`legacyAliases: false` it is exactly the body's `code` (since 3.2):
`not_found`, `idempotency_conflict`, `validation_error`, `blank_input`,
`not_authenticated`, ... The error's class and its other fields are the same
either way.

**`retryAfter`** is the wait the response stated, in whole seconds. Where it
comes from depends on the error:

| Error                                                                                                       | `retryAfter` read from, first match                                                                | Unstated |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------- |
| `LenzRateLimitError` (429)                                                                                  | the `Retry-After` header, then the body's `reset_in_seconds`, `retry_after_seconds`, `retry_after` | `0`      |
| `LenzAPIError` (any 5xx), `LenzUpstreamUnavailableError` (503 `upstream_unavailable` / `capacity`) included | the body's `retry_after`, then `retry_after_seconds`, then the `Retry-After` header                | `null`   |

The client's own retries (429, 5xx and a 409 still in flight) sleep the
`Retry-After` header first, then the body's `reset_in_seconds`,
`retry_after`, `retry_after_seconds`, whatever the status, up to 60 s. A
longer stated wait on a 429 or a typed 503 throws at once with it on
`retryAfter`; on any other 5xx the client keeps to its own backoff.

**`headers`** (since 3.2): the error response's headers as a plain object,
names in lower case (`err.headers?.["retry-after"]`); `undefined` when there
was no HTTP answer or the SDK raised the error itself. **`servedVersion`**
(since 3.2): the `X-Lenz-API-Version` the error response named, `""` when it
named none.

A 2xx answer whose body is not JSON (a proxy's or captive portal's page, a
body cut short) throws `LenzInvalidResponseError`, a `LenzAPIError` with the
real `statusCode`, the `requestId` and `bodyText` (the first 1000 characters
as received); `retryable` is `null`, so resend a paid call only with its
`idempotencyKey`. Since 3.2 so does every answer below 400 that is not a JSON
object, because every endpoint this client calls answers with one:

- an empty or blank body, a 204, a 205 and a `Content-Length: 0` answer
  included (3.0 and 3.1 read those three as `{}`); its message says "empty
  body";
- a body that is JSON but not an object (`null`, a list, a number, a string):
  `bodyText` holds it, and its message says "not a JSON object";
- any redirect (3xx, or a browser's opaque redirect, `statusCode` 0): the API
  never redirects, so something in between did. The client asks `fetch` not to
  follow redirects (`redirect: "manual"`), so the key never goes to the new
  address; the error names the `Location` when there is one, and is not
  retried.

A JSON object with a field of the wrong type where the SDK itself reads it
throws `LenzInvalidResponseError` too (since 3.2), with that answer's
`statusCode`, `headers`, `requestId`, `body` and `bodyText`, instead of a
`TypeError` deeper in or a result of the wrong type: `verifyBatchAndWait` on a
receipt whose `items` is not a list of objects, and a cancel answered with
another job's body (a `LenzAPIError` before, without the answer).

Inside a wait (`wait`, `verifyAndWait`, `verifyBatchAndWait`, `reviewAndWait`,
`citecheckAndWait`), a poll that cannot be read is handled by what it says
about the run. One that says the run ended (a `completed` status whose
`result` is not an object; a body naming the review or check with status
`completed`, `failed` or `cancelled` but missing what the SDK reads) throws
that `LenzInvalidResponseError` at once: polling again would only run to a
timeout that hides why. In `verifyBatchAndWait` it ends only that row, as
`"failed"` with the poll as received in `status_detail` and the error in the
row's `error`, and the other rows complete. Any other unreadable poll (no readable status, a 2xx
that is not JSON, another job's body) is polled again like a 5xx; if the wait
then reaches its `timeoutMs`, and its last poll was such an answer, the
timeout error (`LenzTimeoutError`, `ReviewTimeoutError`,
`CitecheckTimeoutError`) carries that `LenzInvalidResponseError` as its
`cause`, and its message ends "the last polls could not be read". The SDK does
not validate fields it does not read: those are returned as sent.

`statusCode` 0 otherwise means the request got no HTTP answer at all
(`LenzConnectionError`). Before 3.2 a body that is not JSON threw the runtime's
`SyntaxError`, and one that is JSON but not an object failed later with a
`TypeError`.

**Only Lenz errors leave a request** (since 3.2): a `fetch` that rejects (a
`TypeError`, say) is retried and then thrown as `LenzConnectionError`, with the
`fetch` error as `cause`; a 2xx body that breaks off or does not decode is a
`LenzConnectionError` too (resend a paid call with `err.idempotencyKey`), and on
an error status the status stands and the body is lost; a `fetch` that resolves
to something that is not a `Response` is a `LenzConnectionError`. A header
value a request cannot carry (an `idempotencyKey` or an option header with a
line break or a non-ASCII character) is refused before sending with
`LenzValidationError`, never left to `fetch`. Before, these threw the
runtime's own errors. `Content-Type: application/json` is sent only with a
body (a `cancel`, a `DELETE` or a `GET` sends none).

The rule: the SDK refuses locally only what the API would refuse, in the
API's words. A blank input is refused before anything is sent (since 3.2), with
`LenzValidationError`: `statusCode` 0, no `body`, a local `code` (`blank_input`,
`empty_list`, `blank_item`), `param`, and as its message the API's own 422
sentence for that operation, whatever `legacyAliases` says (the same strings
as the Python SDK):

| Call                                | Input                                              | `code`        | `param`       | Message                                                    |
| ----------------------------------- | -------------------------------------------------- | ------------- | ------------- | ---------------------------------------------------------- |
| `verify`, `verifyAndWait`, `assess` | `claim` (or `text`) only whitespace                | `blank_input` | `"claim"`     | `claim is required.`                                       |
| `verify`, `verifyAndWait`, `assess` | no `claim` or `text` at all                        | `blank_input` | `"claim"`     | `claim: Field required`                                    |
| `assess`                            | `claims: []` and no `claim` (the API reads absent) | `empty_list`  | `"claims"`    | `claim: Field required`                                    |
| `assess`                            | a blank item                                       | `blank_item`  | `"claims[1]"` | `claims[1] is blank.`                                      |
| `select`                            | `claims` empty, or every item blank                | `empty_list`  | `"claims"`    | `claims is required.`                                      |
| `select` given `texts`              | `texts` empty, or every item blank                 | `empty_list`  | `"texts"`     | `claims is required.`                                      |
| `select`                            | neither `claims` nor `texts`                       | `empty_list`  | `"claims"`    | `claims: Field required`                                   |
| `review`, `reviewAndWait`           | `text` only whitespace                             | `blank_input` | `"text"`      | `text: send the draft, or one public http(s) URL.`         |
| `review`, `reviewAndWait`           | no `text`                                          | `blank_input` | `"text"`      | `text: Field required`                                     |
| `citecheck`, `citecheckAndWait`     | neither `text` nor `pairs`                         | `blank_input` | `"text"`      | `payload: Value error, send exactly one of text and pairs` |

A field the call does not carry at all (`undefined`, which JSON leaves out)
gets the API's sentence for a missing field. A 422 the API sends itself is
still read by `legacyAliases`: by default, a local refusal says the canonical
sentence above while the same input answered by the server (an older
client, a request built by hand) reads the 2.x one (`"Text is required."`).
An `assess` item that is not a string is `invalid_argument` (`param` `"claims[1]"`), with the message `claims[1] must be a string (got number).` in both modes (the JavaScript type name, `null` for null; the same sentence as the Python SDK, with its type names). As on the API,
the one of `claim` / `text` that has content is used, and blank means empty or
whitespace by the API's rule (a BOM is content). A `select` list with some
blank items is sent unchanged: the API drops the blank ones, and answers
"claims is required." only when none is left, which is all the SDK refuses.
`verifyBatch` items are not checked locally: the API answers a blank item.

**A bad argument** is refused before anything is sent, with
`LenzValidationError` (since 3.2; before, a plain `Error`, and a `TypeError`
for a webhook body that is not bytes): `statusCode` 0, no `body`, the same
message as before, a `code` saying what is wrong and `param` naming the
argument (since 3.2; the codes are the Python SDK's, `param` in this SDK's
camelCase). It is still an `Error`, and a wait stops on it at once.

| `code`              | When                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `param`                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `blank_input`       | `verify` / `assess` with no `claim` (or only whitespace); `review` / `reviewAndWait` with no `text` (or only whitespace); `citecheck` with neither `text` nor `pairs`                                                                                                                                                                                                                                                                                | `"claim"`; `"text"`                                                                                                  |
| `blank_item`        | a blank `assess` item                                                                                                                                                                                                                                                                                                                                                                                                                                | `"claims[1]"`                                                                                                        |
| `empty_list`        | `select` without claims; `assess` with an empty `claims` list (and no `claim`)                                                                                                                                                                                                                                                                                                                                                                       | `"claims"`                                                                                                           |
| `invalid_page_size` | `pageSize` on `verifications.list` / `listAll`, `listReviews` / `listAllReviews` that is not a whole number from 1 to 100                                                                                                                                                                                                                                                                                                                            | `"pageSize"`                                                                                                         |
| `invalid_page`      | a `listAll` / `listAllReviews` start page below 1                                                                                                                                                                                                                                                                                                                                                                                                    | `"page"`                                                                                                             |
| `invalid_id`        | an id that cannot name one thing (not a string, empty, `.`, `..`, a lone surrogate), on every method that puts one in a path, and `wait`                                                                                                                                                                                                                                                                                                             | `"taskId"`, `"reviewId"`, `"citecheckId"`, `"verificationId"`                                                        |
| `invalid_header`    | an `idempotencyKey` a header cannot carry; request-option `headers` that are not an object, or with a bad name, a reserved name, or a value a header cannot carry                                                                                                                                                                                                                                                                                    | `"idempotencyKey"`; `"headers"`                                                                                      |
| `invalid_option`    | request options (`timeoutMs`, `maxRetries`, `signal`, `cancelOnAbort`, options that are not an object), a wait's `timeoutMs` that is not a finite number (`NaN`, `Infinity`, a string), `new Lenz()` / `new LenzWebhooks()` options that are not an object, `new Lenz()` (`timeoutMs`, `maxRetries`, `legacyAliases`), `withOptions()` (an unknown option, `legacyAliases`, an `apiKey` that is not a string), `new LenzWebhooks()` without a secret | the option's name; for an unknown `withOptions()` option, the name as given (`withOptions({ apikey })` → `"apikey"`) |
| `conflicting_input` | `assess` given both `claim` and `claims`; `citecheck` given both `text` and `pairs`, or `maxCitations` beside `pairs`; two spellings of a field that differ (a batch item's `sourceUrl` / `source_url`, a citation pair's)                                                                                                                                                                                                                           | `"claims"`; `"text"`, `"maxCitations"`; `"claims[0]"`, `"pairs[2]"`                                                  |
| `invalid_argument`  | anything else: an input that is not an object (`verify(null)`, `select("t")`, a `verifyBatch` `claims` that is not a list of objects), webhook headers or an `unwrap` request that are not objects, an `assess` item that is not a string, `verifySignature` without a secret, a webhook body that is not bytes                                                                                                                                      | `"input"`, `"claims[1]"`, `"headers"`, `"secret"`, `"body"`                                                          |

`USAGE_ERROR_CODES` lists the SDK's own codes (the `UsageErrorCode` type
names one); the Python SDK has the same list. These are local codes: the same whatever `legacyAliases` says, and never the API's
422 codes, which come only from a response. `param` is `undefined` on an error from the API
(read its `errors` instead). A runtime missing what the SDK needs (WebCrypto,
Node's `crypto` for the synchronous webhook `parse`) and a webhook request
whose body was already read still throw a plain `Error`.

**`LenzInvalidKeyError`** (since 3.2, a subclass of `LenzAuthError`): the key
has a character a key never has inside it, so it cannot be sent (see
[Configuration](#configuration)); thrown when the client or the copy is made,
`statusCode` 0.

**`LenzMissingKeyError`** (since 3.2, a subclass of `LenzAuthError`): a call
that needs a key was made with none configured (no `apiKey`, an empty or
whitespace-only one, no `LENZ_API_KEY`, or a `withOptions` copy made without
one); thrown before sending, `statusCode` 0, message `"API key required"`.
The API's 401 / 403 stay a plain `LenzAuthError`, so a handler for
`LenzAuthError` catches all three; tell them apart with `instanceof`.

`LenzQuotaExceededError` is a **sibling** of `LenzAuthError`, not a subclass —
"fix your key" and "top up your account" are different actions. So if you were
checking `LenzAuthError` to handle an empty balance, that branch stops firing;
add a `LenzQuotaExceededError` case.

## Resuming a verification

If a `checkAndWait` call exceeds its `timeoutMs` (default 600000) or your
process dies mid-poll, the check keeps running. The exception carries the
`checkId`:

```ts
import { CheckTimeoutError } from "lenz-io";

try {
  await client.checkAndWait({ verifier: "fact", items: ["..."] }, { timeoutMs: 30000 });
} catch (exc) {
  if (exc instanceof CheckTimeoutError) {
    console.error("resume later via:", exc.checkId);
  }
}

// Later (different process / restart) — do a single non-blocking poll yourself:
const check = await client.getCheck("chk_abc123");
if (check.status === "completed") {
  console.log(check.result, check.findings);
}
```

## Retention

An account on the Pro or Scale plan can set a retention period on its
[API credentials page](https://lenz.io/api-credentials). Records older than the retention period are removed, and any
read of one — `getReview`, `getCheck`, `verifications.get`, or `wait` / `getStatus` on its task — throws `LenzGoneError`:

```ts
import { LenzGoneError } from "lenz-io";

try {
  await client.getReview("a1b2c3d4");
} catch (exc) {
  if (exc instanceof LenzGoneError) {
    console.error(exc.code, exc.purgedAt); // "purged", "2026-10-01T09:00:00+00:00"
  }
}
```

Removed records also disappear from `listReviews()` and `verifications.list()`. Retrying does not bring a
removed record back. Any warranty certificate already issued for a fact check is kept and can still be downloaded.

## Idempotency

Every call that runs or charges for work sends an `Idempotency-Key` by
default: `review`, `reviewAndWait`, `reviewFile`, `reviewFileAndWait`,
`extract`, `extractFile`, `check`, `checkAndWait`, `verify`, `verifyAndWait`,
`verifyBatch`, `verifyBatchAndWait`, `select`, `assess`, and `citecheck`. The key
is random per call and reused across that call's own retries, so a network
drop or a client timeout doesn't start duplicate work or charge a
second check. It is never derived from the request: the same text sent again
in a new call is a new request. Pin a key with `idempotencyKey: "..."` (so a
retry from another process replays too), or opt out with
`idempotency: false`. A non-empty `idempotencyKey` wins over
`idempotency: false`. Without a key, a retried submit can run (and charge)
twice: opt out only when your caller already dedupes, or with `maxRetries: 0`.

```ts
const started = await client.check({
  verifier: "fact",
  items: ["Sharks don't get cancer"],
  idempotencyKey: `${docId}:check-1`,
});
```

A resend with the same key within 24 hours replays the first answer (the same
receipt, review, or check) instead of running the call again. A resend while
the first call is still running is answered 409 (`body.code`
`idempotency_conflict`); the client waits and asks again with the same key
and body, within the call's retries and timeout. If the first call is still
running after that, it throws that `LenzError` (`statusCode` 409,
`retryable: true`): send it again later with the same key
(`idempotencyKey: err.idempotencyKey`), never with a new one, which would run
the call a second time.

`review`, `check`, and `citecheck` (and their waits) differ here: a 409
`idempotency_conflict` that names the job (`review_id` / `check_id` / `citecheck_id`)
means the first submit with that key created it, so the call returns it as a
`ReviewStarted` / `CheckResult` / `CitecheckStarted` (`status` `"queued"`, `raw` the 409's
body, `httpStatus` 409 and `headers` the 409's) instead of waiting or
throwing. Its `settledByConflict` is `true` (`false` on a normal `200`/`202`
response), so you can tell the two apart; like `raw` it is not
an enumerable key. Read or wait for it by its id as usual.
A submit sent without a key never gets such a 409.

`cancelReview`, `cancelCheck`, `cancelCitecheck`, and `cancel` send none: cancelling again
returns the run as it stands, so a repeat is harmless.

Every error of a call that sent a key carries it as `err.idempotencyKey`,
including the timeout of a `*AndWait` (resending it with that key returns the
work already started). A plain new call mints a new key and can run twice.

Every top-level response carrying `ResponseMeta` also includes a non-enumerable
`idempotentReplayed` boolean on success: `true` when the HTTP response carried
`Idempotent-Replayed: true` (including when an automatic SDK retry replays after
a lost response), and `false` otherwise (a 409 `idempotency_conflict` receipt
reports `settledByConflict: true` and `idempotentReplayed: false`). On `*AndWait`
helpers (`reviewAndWait`, `reviewFileAndWait`, `checkAndWait`, `citecheckAndWait`,
`verifyAndWait`), `idempotentReplayed` reflects the initial `POST` response and
is preserved through subsequent `GET` polls onto the final returned result (and
into `onUpdate`). Pure `GET` waits (`wait`), boolean-returning `delete*` calls,
thrown errors, and `verifyBatchAndWait` (which returns an array of SDK-built
rows; call `verifyBatch` directly to read the receipt's metadata) do not carry
`idempotentReplayed`.

## Steering extract

`extract` returns the checkable statements it finds (`out.statements`), ranked most check-worthy
first. On a long document that is often more than you want to check. Pass
`focus` to narrow it:

```ts
const out = await client.extract({
  text: pitchDeck,
  focus: "market size, growth and competitors",
});
```

A focus can only **select** from the statements the extractor found. It cannot add
a statement, reword one, reorder them, change the output language, or change what
counts as a checkable statement — selection runs over the extracted list, not over your document,
so every statement returned is one an unfocused call would have returned too,
verbatim.

At most 300 characters. A longer focus is rejected with a 422 rather than
truncated, so you never get a subset you did not ask for.

When the document has statements but none fall within your focus, `status` is
`"no_match"` and `statements` is empty (`0` checks charged). The unfocused list is never
substituted — widen the focus and call again.

```ts
if (out.status === "no_match") {
  // nothing in this document matched; broaden the focus
}
```

A focused call costs 1 check when uncached and returning at least one statement (0 checks when `"no_match"`, `"not_a_claim"`, or cached), and counts as one call toward the 1,000/day account limit.

### Locating statements in the text

Pass `locate: true` to keep only the statements that could be traced directly back
to your text, with where the text makes each one:

```ts
const out = await client.extract({ text: draft, locate: true });

for (const found of out.statements ?? []) {
  for (const p of found.positions ?? []) {
    if (p.start === null || p.end === null) continue; // the input was a URL or file
    // Offsets are code points: slice with Array.from, not text.slice.
    const passage = Array.from(draft).slice(p.start, p.end).join("");
    console.log(found.statement, "->", passage); // passage === p.text
  }
}
```

A statement found nowhere in the text, or found with a different figure, is left
out; if none is left, `status` is `"not_a_claim"` (`"no_checkable_claim"` with `legacyAliases: false`). `statements` has one entry
per returned statement, and each entry's `positions` lists every place the text makes it, in text
order (1 to 10).

`start` and `end` (exclusive) count Unicode **code points** in the text as you
sent it. JavaScript's `text.slice(start, end)` counts UTF-16 units, so it
shifts after an emoji; `Array.from(text).slice(start, end).join("")` is the
correct slice. Both are `null` when the input was a URL or uploaded file (there is no raw input string to index); `text` is always the passage as it
appears. The same `Position` shape marks findings and `unchecked` items in `/review` and `/check`.

`statements` is `[]` when every statement was filtered out. Each statement's `positions` is `null` when `locate` was not set
or when positions could not be located, in which case the list is returned
unfiltered. `locate` defaults to `false`.

### Extracting from document files (.docx, .pdf), standalone images (.png, .jpg, .webp), and audio recordings (.mp3, .m4a, .wav, .ogg, .webm)

Instead of raw text or a URL, extract checkable statements directly from Word documents, PDFs, standalone images, or audio recordings using `extractFile`:

```ts
import { readFile } from "node:fs/promises";

const pdfBytes = await readFile("quarterly-report.pdf");
const out = await client.extractFile(pdfBytes, {
  filename: "quarterly-report.pdf",
  focus: "financial highlights and margins",
  locate: true,
});

for (const s of out.statements ?? []) {
  console.log(s.statement);
}
```

Like `reviewFile`, pass a `Uint8Array`, `ArrayBuffer`, or `Blob`/`File` (up to 10 MB; PDFs also accept 1-indexed `startPage` and `endPage`). `filename` is required unless passing a `File` with a name. Supported formats are `.docx`, `.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.mp3`, `.m4a`, `.wav`, `.ogg`, and `.webm`. With `locate: true`, each position carries the matched passage in `text` (`start` and `end` are `null`, as with URL extraction).

## Multi-language output

The Lenz API returns prose fields (`statement`, `rationale`, `suggestion.rewrite`, `suggestion.edits`, `executive_summary`, and panel reasoning) in any of **39 languages**. Pass `language:` on `review`, `reviewAndWait`, `reviewFile`, `reviewFileAndWait`, `extract`, `extractFile`, `check`, `checkAndWait`, or legacy `verify` / `verifyBatch` / `assess` / `citecheck`. Verdict and status enums stay English regardless of language. Serbian (`sr`) is answered in the Latin script. On `extract`, `language` and `focus` are independent — a focus written in any language selects statements emitted in `language`.

```ts
const check = await client.checkAndWait({
  verifier: "fact",
  items: ["La Tierra es plana"],
  language: "es", // Spanish prose output
});
console.log(check.findings[0]?.verdict, check.language);
// Inaccurate es
```

Supported ISO 639-1 codes (39): `en` (default), `es`, `de`, `fr`, `it`, `pt`, `nl`, `sv`, `da`, `no`, `fi`, `bg`, `sr`, `ko`, `pl`, `ru`, `uk`, `hi`, `ar`, `ro`, `el`, `hu`, `cs`, `sk`, `sl`, `mk`, `hr`, `tr`, `sq`, `lt`, `lv`, `et`, `be`, `ca`, `eu`, `is`, `ga`, `cy`, `mt`.

### Answer in the language of the text

Pass `language: "auto"` on `review`, `reviewAndWait`, `reviewFile`, `reviewFileAndWait`, `extract`, `extractFile`, `check`, `checkAndWait`, or legacy `assess`, `verify`, and `verifyAndWait`, and the prose comes back in the language of the submitted text (for a review, one language for the whole draft). A concrete code such as `"es"` always wins, and omitting `language` defaults to English. On `extract`, the statements are written in the language of the text (or fetched page when `text` is a single URL); a short or undetectable text falls back to English, and `out.language` reports the resolved code — pass `language: out.language` on to `checkAndWait` to keep a pipeline in one language rather than re-detecting on short individual statements. `verifyBatch` and `citecheck` do not accept `"auto"` (HTTP 422). A review of a single-URL draft resolves `language` once the page is read (`"auto"` until then, or `"en"` if unreadable).

```ts
const check = await client.checkAndWait({
  verifier: "fact",
  items: ["Die Erde ist flach"],
  language: "auto", // answer in German
});
console.log(check.language);
// de
```

On `assess` with a `claims` list, one language is chosen for the whole request:
the language most items agree on, else English. For a list in mixed languages,
name a code instead.

A runnable version is in [`examples/core/verify-auto.ts`](examples/core/verify-auto.ts).

Per-item override on `verifyBatch`:

```ts
const batch = await client.verifyBatch({
  claims: [
    { claim: "Coffee causes cancer." }, // en (batch default)
    { claim: "El café causa cáncer.", language: "es" }, // overrides
  ],
  language: "en",
});
```

## Configuration

```ts
new Lenz({
  apiKey: "lenz_...", // or set LENZ_API_KEY env var
  baseUrl: "https://lenz.io/api/v1", // override for staging / local
  timeoutMs: 30000,
  maxRetries: 3,
  fetch: customFetch, // inject for tests
  logger: console, // optional: retries (debug), verifyAndWait's task id (info), a cancelOnAbort cancel that did not cancel (warn); silent without one
});
```

`timeoutMs` (a finite number of ms above 0) is the timeout of one HTTP attempt;
`maxRetries` (a whole number, 0 or more) is how many times a failed request is
retried. Any other value throws `LenzValidationError` (see below) when the client is made.

A custom `fetch` is called with the attempt's `signal` in its `init`. The
timeout and a caller's `signal` work by aborting it, so a `fetch` you pass must
honour `init.signal` (every runtime's own `fetch` does); one that drops it
cannot be timed out.

A key is visible ASCII with nothing inside it: one with a space, a line break,
another control character or a non-ASCII character inside it throws
`LenzInvalidKeyError` (a `LenzAuthError`, `statusCode` 0) when the client (or a
`withOptions` copy) is made, before any request (since 3.2; before, every call
failed on it). ASCII whitespace around a key (space, tab, line feed, carriage
return, form feed, vertical tab: a trailing newline read from a file, say) is
trimmed silently, with no warning: `" lenz_...\n"` sends `lenz_...`. Anything
else outside visible ASCII is refused, at the ends too (a non-breaking space,
a BOM). The message never contains the key.

A text containing a lone UTF-16 surrogate (half of an emoji cut by a
`slice`) is sent with each one replaced by U+FFFD; valid pairs are unchanged.

Environment variables:

- `LENZ_API_KEY` — read if `apiKey` is not passed (or is `undefined`). An explicit `apiKey: ""` (or one of only whitespace) means no key and never reads the environment: a call that needs a key throws `LenzMissingKeyError` (a `LenzAuthError`). A server holding several users' keys makes its client with `apiKey: ""` and gives each request its user's key with `withOptions({ apiKey })` (see [Using lenz-io from a server that forwards per-user credentials](#using-lenz-io-from-a-server-that-forwards-per-user-credentials)).
- `LENZ_BASE_URL` — read if `baseUrl` is not passed.

### Per-call options

Every method takes request options for one call: in its options argument
(`verify(input, options)`, `getStatus(taskId, options)`, `usage(options)`, …),
or merged into the options object it already takes (the waits' options,
`getReview`'s `{ triage }`, `verifications.list`'s `{ page, pageSize }`):

```ts
await client.check({ verifier: "fact", items: [statement] }, { timeoutMs: 120_000, maxRetries: 0 });
await client.review({ text: draft }, { signal, headers: { "X-Trace-Id": traceId } });
await client.getReview(reviewId, { triage: ["fix", "review"], signal });
```

| Option       | What it does                                                                                                                                       |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signal`     | Stops the call: every request, retry sleep and poll it makes. Throws `LenzAbortError` (see [Aborting a call](#aborting-a-call)).                   |
| `timeoutMs`  | The timeout of one HTTP attempt, in ms; each retry gets it again.                                                                                  |
| `maxRetries` | How many times a failed request is retried.                                                                                                        |
| `headers`    | Extra request headers. A `User-Agent` or `Accept` here replaces the client's. `null` removes one a `withOptions` copy set; `undefined` is ignored. |

What the options bound, per method:

| Methods                                                                                                                                                                                                                   | `timeoutMs`                                                                                                                         | `maxRetries`                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plain calls (`review`, `reviewFile`, `getReview`, `listReviews`, `deleteReview`, `check`, `getCheck`, `cancel*`, `verify`, `verifyBatch`, `select`, `getStatus`, `citecheck`, `getCitecheck`, `usage`, `verifications.*`) | each attempt (default: the client's, 30 s; `check` keeps a 100 s minimum on the client's default)                                   | each request's retries                                                                                                                                  |
| `extract`, `extractFile`, `assess`                                                                                                                                                                                        | each attempt; used as given (so is a copy's), even below the 150 s / 100 s these wait at least when the timeout is the client's own | each request's retries                                                                                                                                  |
| Waits (`reviewAndWait`, `reviewFileAndWait`, `waitForReview`, `checkAndWait`, `wait`, `verifyAndWait`, `verifyBatchAndWait`, `citecheckAndWait`)                                                                          | stays the wait's whole budget; a poll's attempt timeout is the client's (or the copy's), cut at what is left                        | the submit's; `wait` takes none (it throws). Verification polls keep the client's retries; review, check, and citation-check polls are one attempt each |
| `verifications.listAll`, `listAllReviews`                                                                                                                                                                                 | each page request (options checked when `listAll` is called)                                                                        | each page request's retries                                                                                                                             |
| `withOptions`                                                                                                                                                                                                             | every call made through the copy                                                                                                    | every call made through the copy                                                                                                                        |

The waits also take `cancelOnAbort: true`: when the `signal` fires after the
run was accepted, the run is cancelled on the server too (see
[Cancel the run when the caller goes away](#cancel-the-run-when-the-caller-goes-away)).

For one call, the call's value wins, then the deprecated `timeoutMs` inside an
`extract` / `assess` input, then a `withOptions` copy's, then the client's.
Headers merge (case does not matter; the call's value wins), the others
replace. `extract` and `assess` wait at least 150 s and 100 s when the
timeout is the client's own (`new Lenz({ timeoutMs })` or the default); a
`timeoutMs` given for the call or on a `withOptions` copy is used as given
(3.1 and earlier raised a copy's to the minimum too). **A `timeoutMs` below
100 s on `assess` or 150 s on `extract` can end a call the server is still
running, and charging for**: `/assess` can take about 90 s and charges before
its panel runs, so the caller pays and loses the answer. Resend it with the
same idempotency key (`err.idempotencyKey`) to get that answer rather than
running it twice. Invalid values (a `timeoutMs` that is
not a finite number above 0, a `maxRetries` that is not a whole number from 0,
a timeout above 2,147,483,647 ms (the longest a timer can hold), a header name
that is not a valid token, a header value that is not a string or `null`, or
one that is not visible ASCII with spaces and tabs only between visible
characters) throw `LenzValidationError` before any request. `X-Lenz-API-Version`, `Idempotency-Key` (use `idempotencyKey`),
`Authorization` (use `apiKey`), `Content-Type`, `Content-Length`, `Host` and
`Transfer-Encoding` cannot be set as options.

`client.withOptions(options)` returns a copy of the client whose options apply
to every call made through it. The copy is cheap: it shares the `fetch`, key,
base URL and logger, keeps your subclass and any method you replaced, and
leaves the original untouched. A copy's `timeoutMs` is also the attempt timeout
of its waits' polls. A copy of a copy starts from the first copy's options: its
headers merge over them, its signal is added to the first copy's, and its
`timeoutMs` / `maxRetries` replace them. A call reads its options once, when it
is made: changing the objects you passed afterwards changes nothing, for every
page of a `listAll` and every poll of a wait too.

A copy is made without running your constructor, so it cannot carry
JavaScript `#private` fields: a subclass method that reads one throws a
`TypeError` on a copy (a wait then ends with that error). A subclass that
keeps state in `#private` fields should not be copied with `withOptions`;
pass the options per call instead, or keep that state in ordinary properties.

```ts
const quick = client.withOptions({ timeoutMs: 10_000, maxRetries: 1 });

// One copy per incoming request: the call stops when the caller goes away.
export async function POST(request: Request): Promise<Response> {
  const { claim } = (await request.json()) as { claim: string };
  const perRequest = client.withOptions({ signal: request.signal });
  return Response.json(await perRequest.assess({ claim }));
}
```

`withOptions` also takes `apiKey`: a copy that sends another key (or OAuth
access token) on the same transport, for a server that calls Lenz for several
accounts. Only when `apiKey` is absent does the copy keep the client's key;
given as `undefined`, `null`, an empty or a whitespace-only string (a tenant
with no key), the copy has no key, and a call that needs one throws
`LenzMissingKeyError` (a `LenzAuthError`) before sending. A copy never reads `LENZ_API_KEY`. A key with
a space, a control character or a non-ASCII character inside it throws
`LenzAuthError` when the copy is made. An option name `withOptions` does not take
(`apikey`, `api_key`, ...) throws.

```ts
const client = new Lenz({ apiKey: process.env.LENZ_API_KEY });
const forTenant = client.withOptions({ apiKey: tenant.lenzKey });
await forTenant.assess({ claim });
```

An OAuth access token for the Lenz API works wherever the API key goes: pass it as `apiKey` or in `LENZ_API_KEY`.

### Results as the API sends them (`legacyAliases`)

> **Deprecated.** The `"Error"` verdict value and the `legacyAliases`
> compatibility layer are deprecated and will be removed in a future major
> release (4.0). Nothing changes today. Read a failed `assess` row from
> `status === "failed"` and its `failure` block (`code`, `retryable`), and
> use `new Lenz({ legacyAliases: false })` to read results as the API sends
> them.

3.x results also carry the names and values 2.x returned, computed from the
`2026-10-11` response (see [Newer field names](#newer-field-names)).
`new Lenz({ legacyAliases: false })` turns that off: each result is exactly
the body the API sent. The default is `true`, so 3.x behaviour is unchanged.
It is set on the client; a `withOptions` copy keeps it (and throws if given
it). The result types are unchanged; with `false`, these are not added:

| Result                                                                                                                                                   | Not added with `legacyAliases: false`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A verification (`verifications.get`, `list` / `listAll` items, `wait` / `verifyAndWait`, a batch result's `verification`, a review row's `verification`) | `modified_at`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `getStatus` (also a batch result's `status_detail` and a needs-input error's `payload`)                                                                  | on a pause, each option's `text` (options carry `claim` only); on `failed`, the flat `error`, `failure_reason`, `failure_class`, `retryable`, `docs_url`, `hint` and `failure.failure_reason`; on `cancelled`, the same flat fields and the `failure` block built when the API sent none                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `assess`                                                                                                                                                 | on a failed row, `verdict: "Error"` and `confidence: "low"` (both stay `null`), and on every row `error_code`, `hint`, `identified_claims`, `candidate_claims`, `failure.failure_reason`; at the top, `error`, `error_code`, `candidate_claims`, `status`, `failure.failure_reason`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `extract`                                                                                                                                                | `claim`, `identified_claims`, `candidate_claims`, `locations`, and `status` stays `no_checkable_claim` (not `not_a_claim`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `verifyBatch` / `select` receipts, `verifyBatchAndWait` results                                                                                          | each item's `claim_text`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `usage`                                                                                                                                                  | `credits.bonus`, `quota_resets_at` and the `verify` / `ask` / `assess` blocks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `getReview`, `reviewAndWait`, `cancelReview`                                                                                                             | `failure_reason` in every failure block (the review's, `failures`, `issues`, each claim row's assessment and verification, each citation row's check, `citation_issues`, `citation_failures`); on an assessment, `identified_claims`, `error_code`, `hint`; in `summary`, `claim_limit_reached` and the second name of `citation_limit_reached` / `citation_limit_exceeded`; and the defaults for keys the body lacks (`[]` for `citations`, `citation_issues`, `citation_failures`; `null` for `more_claims`, `more_claim_locations`, `more_citations`, rows' `positions`, `suggested_edits`, `suggested_rewrite`, `missing_quote`, the summary's citation counts and `policy.max_citations`; `0` for `summary.citation_issues`; `false` for `policy.suggest_edits`) |
| `getCitecheck`, `citecheckAndWait`, `cancelCitecheck`                                                                                                    | `failure_reason` in every failure block, the second name of the citation limit, and the `[]` / `null` defaults for `citations`, `citation_issues`, `citation_failures`, `more_citations`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Errors (their classes and fields, `ReviewFailedError` / `CitecheckFailedError`
included), webhook events and the requests sent are the same either way, with
two exceptions: the `partial` of a `ReviewTimeoutError` /
`CitecheckTimeoutError` (the last body the wait saw) is that body as the API
sent it, and `err.code` is exactly the `code` of the response body (since 3.2;
see [Errors](#errors)).

**A field sent as `null`** (since 3.2). A few fields keep a 3.x type without
`null` (an assess row's `verdict` / `confidence`, the assess `error_code`, a
pause option's `text`, a status's `reason` / `hint` /
`progress` / `claims` / `docs_url` / `error` / `failure_class` /
`failure_reason`, and the `usage` blocks `verify` / `ask` / `assess`), and the
API may send them as `null` (a stored replay, a value it has none of). By
default that is read as if the field were not sent: absent, or the 2.x value
the client fills there (an option's `text` is its `claim`). With
`legacyAliases: false` the `null` stays, as sent, and `raw`
always holds it. Webhook events keep a `null` as 2.21 delivered it. One more
field can be `null` and is typed `string`: a review failure block's
`docs_url`; check it before use.

**The body as received: `raw`** (since 3.2). Whatever `legacyAliases` says,
each result carries `raw`: the JSON object it was read from, exactly as
received, with none of the names or defaults the SDK adds. It is a getter, not
an own enumerable key, so it does not show in `JSON.stringify`, `Object.keys`,
a spread or a deep-equal, and each read is a fresh deep copy (change it
freely): the result keeps the response text and parses it on each read.

```ts
const out = await client.check({ verifier: "fact", items: ["A.", "B."] });
out.raw; // { check_id: ..., findings: [...], ... } as sent
```

Nested objects hold their own part of the body (since 3.2, as on the Python
SDK):

```ts
out.findings[0]?.raw; // that finding's object
const check = await client.getCheck(checkId);
check.stats?.raw; // the stats object
```

Covered: every result that is one answer's body (`review`, `reviewFile`, `getReview`, `listReviews`, `cancelReview`, `extract`, `extractFile`, `check`, `getCheck`, `cancelCheck`, `verify`, `verifyBatch`,
`select`, `getStatus`, `cancel`, `assess`, `usage`,
`verifications.get` / `list` / `getCertificate`, `citecheck`,
`getCitecheck`, `cancelCitecheck`, and what `reviewAndWait`, `reviewFileAndWait`, `checkAndWait`, and
`citecheckAndWait` return: the final poll's body), and every object nested in
one that the body holds at the same place (assess rows and their `failure`,
a status's `result`, review rows, their `assessment` / `verification` and the
`summary`, citation rows, the items of a list page and of `listAll`, ...;
lists themselves carry none). A wait's verification (`wait`,
`verifyAndWait`, and each `verification` of a `verifyBatchAndWait` row) holds
the verification as the final poll sent it; a row's `status_detail` holds that
poll's body. A `review` / `citecheck` receipt settled by a 409 that names the
job holds that 409's body. Not covered: a `verifyBatchAndWait` row itself (the
SDK builds it), and an object the SDK added (a default, a 2.x block). An
object that carries its own `raw` key keeps it.

**The status and headers: `httpStatus` and `headers`** (since 3.2). Every
result that is one answer's body (the list above) also carries the HTTP
status it came with and its headers, names in lower case, the same record an
error's `err.headers` is:

```ts
const started = await client.review({ text: draft });
started.httpStatus; // 202
started.headers?.["location"]; // the review's URL (review and citecheck receipts send it)
started.headers?.["retry-after"]; // a wait, when the answer states one
started.headers?.["x-request-id"]; // quote it on a support ticket
started.idempotentReplayed; // true when the server returned a stored idempotent replay
```

Like `raw`, they are not enumerable keys, so a copy drops them: a spread
(`{ ...out }`), `structuredClone`, `JSON.parse(JSON.stringify(out))` and a
deep-equal do not carry or compare them. Read them from the result itself
(or copy them by name). Each read of `headers` is a fresh copy. `reviewAndWait` /
`citecheckAndWait` report their final poll's. Only the top-level result has
them: an object nested in it (`out.claims[0]`, `status.result`), a `wait()`
verification (read from inside the final poll's body; `verifyAndWait` still
attaches `idempotentReplayed` from its initial `POST`) and a
`verifyBatchAndWait` row (built by the SDK) do not. A `review` / `citecheck`
receipt settled by a 409 that names the job carries that 409's (see
[Idempotency](#idempotency)). An object that carries its own key of any of
those names keeps it. The `ResponseMeta` type names them (all optional), and
the response types extend it.

On the result of a top-level call `httpStatus` and `headers` are required in
the types (since 3.2): the methods return `Result<T>` (`T & ResultMeta`, where
`ResultMeta` is `{ httpStatus: number; headers: Record<string, string>; idempotentReplayed?: boolean }`), so
`out.httpStatus` is a `number` with no guard. Nested objects, a wait's
verification and a `verifyBatchAndWait` row keep `ResponseMeta`. `getStatus`
and `verifyBatch`, which the waits call through and 2.x code overrides, keep
their plain types (their results carry both at runtime). A subclass that
overrides another of these methods declares `Promise<Result<T>>` (for example
`override async verify(input: VerifyInput): Promise<Result<TaskAccepted>>`),
and a stub or mock returning a plain object needs a cast
(`as unknown as typeof client.verify`).

## Using lenz-io from a server that forwards per-user credentials

A gateway, an MCP server or any backend that calls Lenz on behalf of its own
users, each with their own Lenz API key or OAuth access token:

```ts
import { Lenz, LenzError } from "lenz-io";

// One client for the process. No key of its own, and LENZ_API_KEY is never read.
const lenz = new Lenz({
  apiKey: "",
  legacyAliases: false, // results and error codes exactly as sent
  maxRetries: 0, // you own the retry budget
});

export async function check(userToken: string, statement: string, signal: AbortSignal) {
  try {
    // Inside the try: a malformed key throws LenzInvalidKeyError (a LenzAuthError) here.
    const client = lenz.withOptions({ apiKey: userToken, signal });
    const out = await client.checkAndWait({ verifier: "fact", items: [statement] });
    return out.raw; // the API's JSON object, as received
  } catch (err) {
    if (err instanceof LenzError) {
      return { error: err.code, status: err.statusCode, body: err.body };
    }
    throw err;
  }
}
```

- **Per-user keys**: `withOptions({ apiKey })` per request, on the same
  client. A copy never reads `LENZ_API_KEY`; an empty or whitespace-only key,
  `undefined` or `null` gives a copy with no key, and a call that needs one
  throws `LenzMissingKeyError` (a `LenzAuthError`) before sending. ASCII whitespace around a key is
  trimmed silently. A key with a space, a control character or a non-ASCII
  character inside it throws `LenzInvalidKeyError` (a `LenzAuthError`) when
  the copy is made. Copies are cheap and independent: make one per request.
- **`legacyAliases: false`** is a constructor option only (`withOptions`
  throws if given it): every copy reads like its client. Results are what the
  API sent, and `err.code` is the body's `code`.
- **Headers**, highest first: the call's `headers`, then the copy's (a copy
  of a copy merges over the first), then the client's defaults
  (`User-Agent: lenz-io-node/<version>`, `Accept: application/json`), which a
  `User-Agent` or `Accept` in `headers` replaces. Names match in any casing.
- **Reserved headers**: `Authorization` (from the key), `Idempotency-Key`
  (`idempotencyKey` / `idempotency`), `Content-Type` and `X-Lenz-API-Version`
  are set by the SDK, and `headers` refuses them (with `Content-Length`,
  `Host` and `Transfer-Encoding`), in any casing.
- **Timeouts**: a `timeoutMs` on the copy or the call is used as given, also
  on `assess` and `extract` (only the client's own timeout is raised to their
  100 s / 150 s minimum). Below that minimum it can end a call the server is
  still running and charging for (`/assess` can take about 90 s and charges
  before its panel runs): leave it out, or give at least 100 000 / 150 000.
  A custom `fetch` must honour `init.signal`.
- **Retries**: `maxRetries: 0` when your caller has its own deadline or retry
  budget; the SDK then sends each request once. A resend should reuse
  `err.idempotencyKey`.
- **Raw bodies**: `result.raw` is the JSON object a result was read from, and
  `result.httpStatus` / `result.headers` its status and headers (see
  [Results as the API sends them](#results-as-the-api-sends-them-legacyaliases));
  `err.body` is an error's, `err.headers` its response headers, and
  `err.retryAfter` the parsed wait (see [Errors](#errors) for which wins).
- **Errors as text**: `String(err)` is the message plus `Cause:`, `Fix:`,
  `Docs:` and `Request ID:` lines; the SDK never puts the key in it, but a
  422's text can quote the input. For a structured answer, forward `code`,
  `statusCode`, `retryable`, `retryAfter` and `requestId` instead.

## Compatibility

- Node 22.12+ (22, 24)
- ESM + CJS dual exports
- TypeScript types included
- Runs on Node 22.12+ and on edge runtimes with no Node built-ins: the `workerd`, `edge-light` and `deno` export conditions resolve to the main build, which imports none, ahead of the `browser` one (which has no webhook receiver). Tested: Cloudflare Workers (`workerd`, without the Node compatibility flag), Deno and Bun. Vercel Edge and Next.js edge runtime are supported through the `edge-light` condition but not tested in a real Next.js build. Verify webhooks there with `await webhooks.unwrap(request)`; the synchronous `parse` needs Node. Bun and Node use the main build. The client needs `globalThis.fetch` (every runtime above has it; pass `fetch` in the options otherwise)

## Contributing

```bash
git clone https://github.com/lenzhq/lenz-io-node && cd lenz-io-node
npm install
git config core.hooksPath scripts/hooks   # one-time: enables pre-commit
```

The pre-commit hook mirrors CI exactly (`npm run lint`, `npm run type`,
`npm test`, `npm run build`). Runs ~10s per commit on a warm cache. Skip
once with `git commit --no-verify` when you must.

## Bug reports + feature requests

[github.com/lenzhq/lenz-io-node/issues](https://github.com/lenzhq/lenz-io-node/issues)

For commercial use, volume pricing, or onboarding support,
[get in touch](https://lenz.io/contact).

## License

MIT. See [LICENSE](LICENSE).

## Maintainer

[@lenzhq](https://github.com/lenzhq)
