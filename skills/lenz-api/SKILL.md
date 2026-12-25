---
name: lenz-api
description: >-
  Verify factual statements, figures, internal logic, and source citations in text, URLs, or documents using the Lenz Accuracy Verification API (/review, /extract, /check) and the official lenz-io TypeScript/Node.js SDK. Use when an agent needs to review whole drafts across all six verifiers (fact, citation, math, visual, logic, reference), extract atomic statements, run targeted verifier checks, or integrate document accuracy verification into publishing, research, or LLM output pipelines.
---

# Lenz Accuracy Verification API (`lenz-api`)

Lenz checks the facts, figures, and citations in your work so you can sign off or publish with confidence — an accuracy verification API for documents and automated publishing pipelines.

## Three Endpoints (`/review`, `/extract`, `/check`)

`/review` runs the whole document check in one call; `/extract` and `/check` expose its composable parts so custom pipelines can filter, route, or batch individual verifiers.

| Endpoint                                                                                                    | SDK methods                                                                                                                                                                                           | Returns                                                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Review** (`POST /api/v1/review`, `POST /api/v1/review/file`, `POST /api/v1/reviews/{review_id}/continue`) | `review`, `reviewAndWait`, `reviewFile`, `reviewFileAndWait`, `continueReview`, `continueReviewAndWait`, `getReview`, `listReviews`, `listAllReviews`, `cancelReview`, `deleteReview`, `exportReview` | `findings[]`, `unchecked[]`, `outcome` (`clean \| issues_found \| incomplete \| unchecked`), `credits.charged` |
| **Extract** (`POST /api/v1/extract`, `POST /api/v1/extract/file`)                                           | `extract`, `extractFile`                                                                                                                                                                              | `statements[]` (`{ statement, positions }`), `status` (`ready \| not_a_claim \| no_match`), `language`         |
| **Check** (`POST /api/v1/check`, `GET /api/v1/checks/{check_id}`)                                           | `check`, `checkAndWait`, `getCheck`, `cancelCheck`                                                                                                                                                    | `findings[]`, `outcome`, `credits.charged`                                                                     |

## Six Verifiers

Both `/review` and `/check` emit the same unified `Finding` shape (`item_id`, `verifier`, `status`, `is_issue`, `statement`, `positions`, `verdict`, `confidence`, `rationale`, `suggestion`, `fact`, `citation`, `failure`):

- **`fact`** — Verifies factual assertions against primary and authoritative sources (or caller-supplied `suppliedSources`). When a statement warrants a fuller investigation, Lenz runs a four-stage multi-model pipeline (`Framing → Research → Panel Review → Conclusion`, with three independent reviewers) at 0 extra checks. Verdicts: `Accurate`, `Mostly accurate`, `Mixed`, `Mostly inaccurate`, `Inaccurate`, `No Public Record`. Carries `finding.fact` (`{ sources: [{ title, url }], url, coverage? }`, where `coverage` is owner-only warranty status on completed fact findings and `null` or absent otherwise).
- **`citation`** — Checks URLs (`url`), DOIs (`doi`), and legal authorities (`cite` — statutes, regulations, EU acts, cases) against the cited source and bibliographic registries. Verdicts: `Supported`, `Partly supported`, `Contradicted`, `Unsupported`, `Not checked`. Carries `finding.citation` (`cited`, `source`, `reason`, `snippet`, `missing_quote`, `registry`, `hint`).
- **`math`** — Checks table sums, percentages, rates, and cross-section figures against the document itself. Run it with `review` (`verifiers: ["math"]` for this verifier alone); deprecated on `/check`. Clean checks pass silently (0 checks); only surfaced issues emit a finding.
- **`visual`** — Checks figures, charts, and tables in `.pdf` and `.docx` files uploaded to `reviewFile` / `reviewFileAndWait` (not standalone `/check`). Clean checks pass silently (0 checks); only surfaced issues emit a finding.
- **`logic`** — Checks closed-book logical consistency across the document. Run it with `review` (`verifiers: ["logic"]` for this verifier alone); deprecated on `/check`. Clean checks pass silently (0 checks); only surfaced issues emit a finding.
- **`reference`** — Checks internal cross-references within a document inside `review` / `reviewFile` (not standalone `/check`). Clean checks pass silently (0 checks); only surfaced issues emit a finding.

## Authentication & Installation

Set `LENZ_API_KEY` (`lenz_...`, issued at [https://lenz.io/api-credentials](https://lenz.io/api-credentials)):

```bash
export LENZ_API_KEY=lenz_...
npm install lenz-io
```

---

## TypeScript SDK Examples

### 1. Review a Draft or File (`/review`, `/review/file`)

`maxChecks` (`>= 1`) caps checks across all verifiers, citations included; omit it to check all extracted statements and citations. Set `suggestEdits: true` to receive both standalone rewrites (`suggestion.rewrite`) and character-offset span edits (`suggestion.edits`).

```ts
import { Lenz } from "lenz-io";

const client = new Lenz(); // reads LENZ_API_KEY

const review = await client.reviewAndWait({
  text: "The EU AI Act entered into force on 1 August 2024. Fines reach 7% of global annual turnover.",
  maxChecks: 30,
  suggestEdits: true,
  language: "auto",
});

console.log(review.outcome); // clean | issues_found | incomplete | unchecked
for (const f of review.findings) {
  if (f.status === "failed" || !f.is_issue) continue;
  console.log(`[${f.verifier}] ${f.verdict} (${f.confidence}): ${f.statement}`);
  if (f.rationale) console.log("  Rationale:", f.rationale);
  if (f.suggestion?.rewrite) console.log("  Rewrite:", f.suggestion.rewrite);
}
console.log("Checks charged:", review.credits.charged);
```

Upload `.docx`, `.pdf` (optional 1-indexed `startPage` / `endPage`), image (`.png`, `.jpg`, `.webp`), or audio (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) files with `reviewFileAndWait`, and export annotated `.docx` files with `exportReview`:

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { Lenz } from "lenz-io";

const client = new Lenz();

const review = await client.reviewFileAndWait(readFileSync("report.docx"), {
  filename: "report.docx",
  maxChecks: 50,
  suggestEdits: true,
});

const exported = await client.exportReview(review.review_id, { format: "docx" });
writeFileSync(exported.filename, exported.data);
```

### 2. Continue a Review (`continueReview`, `continueReviewAndWait`)

Items beyond `maxChecks`, or left when a review stopped early, are listed in `review.unchecked` (`{ item_id, verifier, statement, citation, positions }`). `review.pending_verifiers` names verifiers whose discovery did not finish. `continueReviewAndWait` runs both without resubmitting the document, and new results join the review's `findings`:

```ts
if (review.unchecked?.length || review.pending_verifiers?.length) {
  const continued = await client.continueReviewAndWait(review.review_id);
  console.log(continued.continuation?.status, continued.findings.length);
}
```

- `itemIds`: up to 200 `item_id` values from `review.unchecked`, or from failed `review.findings` that were not charged. Cannot be combined with `verifiers`.
- `verifiers`: a subset of the six verifiers to continue.
- `maxChecks`: integer `>= 1`; omit to run all eligible items.
- Settings (webhook URL, visibility, language, supplied sources, source exclusions) come from the original review.
- `continueReviewAndWait` returns the review even when the continuation ends `failed` or `cancelled`: read `continuation.status`.
- `continueReview` returns without waiting: the full review when nothing eligible remains (HTTP 200, 0 checks), or `{ review_id, continuation, poll_after_seconds }` (HTTP 202). Poll with `getReview(reviewId, { runId })`; stop only that run with `cancelReview(reviewId, { runId })`.
- One continuation can be active per review (409 `review_running`). Expired content throws `LenzGoneError` (410 `content_expired`).

### 3. Extract Statements and Check Them (`/extract` → `/check`)

`/extract` pulls checkable factual statements for `/check`; to check a whole document across all verifiers, use `/review`. `/check` accepts 1 to 20 items per call and has no `depth` parameter — it returns HTTP 200 when settled on the initial request or HTTP 202 + poll when a fuller investigation runs (`checkAndWait` handles both).

- `context`: up to 1,000 chars of entity/scope disambiguation on `fact` (never treated as evidence), or up to 10,000 chars of surrounding passage/table context on `math` and `logic`. Rejected on `citation`.
- `excludeSources`: up to 20 URLs, DOIs, or bare domains excluded from search evidence (`fact` only).
- `suppliedSources`: up to 50 reference documents (`{ title?, text, url?, published_date? }`, up to 500,000 total chars).

```ts
import { Lenz } from "lenz-io";

const client = new Lenz();

const extracted = await client.extract({
  text: llmAnswer,
  focus: "financial figures and launch dates",
  locate: true,
});

const statements = extracted.statements ?? [];
if (statements.length > 0) {
  const checked = await client.checkAndWait({
    verifier: "fact",
    items: statements.slice(0, 20),
    context: "Q3 2025 earnings summary for Acme Corp.",
    excludeSources: ["example.com"],
    suggestEdits: true,
  });

  for (const f of checked.findings) {
    if (f.is_issue) {
      console.log(f.verdict, f.statement, f.suggestion?.rewrite);
      for (const s of (f.fact?.sources ?? []).slice(0, 3)) {
        console.log(" -", s.title, s.url);
      }
    }
  }
}
```

### 4. Check Citations Directly (`/check`)

The primary `/check` verifiers are `fact` and `citation`. For `math` or `logic`, call `review` with `verifiers: ["math"]` or `verifiers: ["logic"]`.

```ts
const citations = await client.checkAndWait({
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
      statement: "GDPR administrative fines reach up to 4% of worldwide annual turnover.",
      cite: "Regulation (EU) 2016/679",
    },
  ],
});

for (const f of citations.findings) {
  if (f.is_issue) {
    console.log(
      f.verdict,
      f.citation?.cited.url ?? f.citation?.cited.doi ?? f.citation?.cited.reference,
    );
  }
}
```

### 5. Verify Webhooks (`LenzWebhooks`)

```ts
import { LenzWebhooks, isEvent } from "lenz-io";

const webhooks = new LenzWebhooks({ secret: process.env.LENZ_WEBHOOK_SECRET! });
const event = await webhooks.unwrap(request); // WebCrypto; pass raw Request before reading body

if (isEvent(event, "review.completed")) {
  const issues = (event.review.findings ?? []).filter((f) => f.is_issue);
  console.log(event.reviewId, issues.length);
} else if (isEvent(event, "review.continuation.completed")) {
  // event.review is the full review, findings from before the continuation included.
  console.log(event.reviewId, event.runId, event.continuation.progress.completed);
} else if (isEvent(event, "check.completed")) {
  const issues = (event.check.findings ?? []).filter((f) => f.is_issue);
  console.log(event.checkId, issues.length);
} else if (isEvent(event, "certificate.timestamped")) {
  // Wait for `certificate.timestamped` before publishing when warranty cover is required.
  console.log(event.coverage.certificate_id, event.coverage.status);
}
```

---

## Pricing (Checks) & Caching

Usage is metered in **checks** (`1 action = 1 check`). On the wire, JSON payloads keep the field name `credits` (for example `review.credits.charged` and `check.credits.charged`).

- **`fact` check**: 1 check per statement checked. Fuller four-stage investigations inside `/review` and `/check` are prepaid (0 extra checks).
- **`citation` check**: 1 check per citation checked. Unreadable or cached citations cost 0 checks.
- **`math`, `visual`, `logic`, `reference` checks in a review**: 0 checks when clean; 1 check when an issue is surfaced.
- **Standalone `/extract` (`/extract/file`)**: 1 check per call that returns at least 1 statement and is not cached; 0 checks when no statements are found or on a cache hit (1,000 calls/day cap).
- **Failed items & cache hits**: 0 checks. Verdict caching is strictly per-account (never shared across customers), with a 24h default TTL and 1h for time-sensitive statements.

## Key Semantics

1. **Branch on `finding.is_issue` and `finding.status`**:
   - Completed findings that need attention set `is_issue: true`. Failed items (`status: "failed"`, e.g. `failure.code === "no_checkable_claim"`) cost 0 checks.
   - Do not read deprecated `review.issues`, `review.citation_issues`, `review.claims`, `extracted.claims`, or pass deprecated `maxCitations`, `maxAssessments`, `maxVerifications`, `verdicts`, or `confidence` in new code.
   - On `check`, do not pass deprecated `reviewId`, `items[].reviewIndex`, or `items[].citation`: use `continueReview`. Read `item_id`, not `review_index` or `unchecked[].index`.
2. **`"No Public Record"`**:
   - Returned when no public record in the examined evidence settles the statement. It is neither confirmed nor refuted — never treat `"No Public Record"` as `Inaccurate`.
3. **Languages**:
   - 39 ISO 639-1 languages are supported. Pass `language: "auto"` on `review`, `extract`, or `check` (and legacy `assess` or `verify`, not `verifyBatch` or `citecheck`) to write free-form prose (`rationale`, `suggestion.rewrite`) in the input's language while keeping verdict enums in English.
   - Character offsets (`positions`, `suggestion.edits`) are Unicode code points (`Array.from(text).slice(start, end).join("")`), not UTF-16 code units.

## Legacy Endpoints

Earlier single-stage endpoints remain supported for existing callers (1 check per claim or checked citation), using legacy verdict labels (`True`, `Mostly True`, `Mixed`, `Mostly False`, `False`, `No Public Record`, with `lenz_score` 1–10 or `null` on `No Public Record`):

- **`assess`** (`POST /api/v1/assess` — `client.assess({ claim })` / `client.assess({ claims })`)
- **`verify` / `verifyBatch`** (`POST /api/v1/verify`, `POST /api/v1/verify/batch` — `client.verify`, `client.verifyAndWait`, `client.verifyBatch`, `client.verifyBatchAndWait`, `client.verifications.*`)
- **`citecheck`** (`POST /api/v1/citecheck` — `client.citecheck`, `client.citecheckAndWait`, `client.getCitecheck`, `client.cancelCitecheck`)

Prefer `/review`, `/extract`, and `/check` for all new integrations.

## Developer Documentation & OpenAPI

- **Overview**: [https://lenz.io/developers.md](https://lenz.io/developers.md)
- **Quickstart**: [https://lenz.io/docs/quickstart.md](https://lenz.io/docs/quickstart.md)
- **Going to Production**: [https://lenz.io/docs/production.md](https://lenz.io/docs/production.md)
- **Error Reference**: [https://lenz.io/docs/errors.md](https://lenz.io/docs/errors.md)
- **Citation Checks**: [https://lenz.io/docs/citations.md](https://lenz.io/docs/citations.md)
- **Covered Verification**: [https://lenz.io/docs/coverage.md](https://lenz.io/docs/coverage.md)
- **OpenAPI 3.1 Spec**: [https://lenz.io/api/v1/openapi.json](https://lenz.io/api/v1/openapi.json)
