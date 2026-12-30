---
name: lenz-api
description: >-
  Verify factual statements, figures, internal logic, and source citations in text, URLs, or documents using the Lenz Accuracy Verification API (/review, /extract, /check, protocol 2027-02-01) and the official lenz-io v5 TypeScript/Node.js SDK. Use when an agent needs to review whole drafts across all six verifiers (fact, citation, math, visual, logic, reference), extract atomic statements, run targeted fact or citation checks, or integrate accuracy review into publishing, research, or LLM output pipelines.
---

# Lenz Accuracy Verification API (`lenz-api`)

Lenz checks the facts, figures, and citations in your work so you can sign off or publish with confidence — an accuracy verification API (`X-Lenz-API-Version: 2027-02-01`) for documents and automated publishing pipelines.

## Three Endpoints (`/review`, `/extract`, `/check`)

`/review` runs the whole document check in one call; `/extract` and `/check` expose its composable parts so custom pipelines can filter, route, or batch checks.

| Endpoint                                                                                                    | SDK methods                                                                                                                                                                                                            | Returns                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Review** (`POST /api/v1/review`, `POST /api/v1/review/file`, `POST /api/v1/reviews/{review_id}/continue`) | `review`, `reviewAndWait`, `reviewFile`, `reviewFileAndWait`, `continueReview`, `continueReviewAndWait`, `getReview`, `waitForReview`, `listReviews`, `listAllReviews`, `cancelReview`, `deleteReview`, `exportReview` | `findings[]`, `unchecked[]`, `stats`, `warnings[]`, `result` (`clean \| needs_review \| issues_found \| incomplete \| unchecked`), `credits.charged` |
| **Extract** (`POST /api/v1/extract`, `POST /api/v1/extract/file`)                                           | `extract`, `extractFile`                                                                                                                                                                                               | `statements[]` (`{ statement, positions }`), `status` (`ready \| no_checkable_claim \| no_match`), `language`                                        |
| **Check** (`POST /api/v1/check`, `GET /api/v1/checks/{check_id}`)                                           | `check`, `checkAndWait`, `getCheck`, `cancelCheck`, `listChecks`, `deleteCheck`                                                                                                                                        | `findings[]`, `stats`, `warnings[]`, `result`, `credits.charged`                                                                                     |
| **Certificates** (`GET /api/v1/certificates`, `GET /api/v1/certificates/{certificate_id}`)                  | `listCertificates`, `getCertificate`                                                                                                                                                                                   | Signed Covered Verification warranty certificates                                                                                                    |

## Six Verifiers & Unified 5-Verdict Scale

Both `/review` and `/check` emit the same unified `Finding` shape (`item_id`, `index`, `verifier`, `status`, `triage`, `statement`, `positions`, `verdict`, `confidence`, `rationale`, `suggestion`, `fact`, `citation`, `math`, `visual`, `failure`) using one verdict scale across **all six verifiers**:

| Verdict                 | Triage (1-to-1) | Meaning                                                                                                                                                             |
| ----------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Supported`             | `ok`            | Supported by primary evidence or the cited source.                                                                                                                  |
| `Partly supported`      | `review`        | Partly supported or missing material qualification; review before publishing.                                                                                       |
| `Insufficient evidence` | `review`        | No public or cited record settles the statement (including citation `not_in_source`).                                                                               |
| `Partly contradicted`   | `fix`           | Partially contradicted or materially inaccurate (including citation `metadata_mismatch`); fix before publishing.                                                    |
| `Contradicted`          | `fix`           | Directly contradicted by primary evidence or the cited source (including citation `quote_not_in_source`, `page_not_found`, `doi_not_found`); fix before publishing. |
| `Not checked`           | `not_checked`   | Could not be checked (e.g. blocked or unreadable source).                                                                                                           |

Verifiers:

- **`fact`** — Verifies factual assertions against primary and authoritative sources (or caller-supplied `suppliedSources`). Carries `finding.fact` (`{ sources, sources_researched?, url, coverage? }`). Available on `/review` and `/check`.
- **`citation`** — Checks URLs (`url`), DOIs (`doi`), and legal authorities (`cite`) against the cited source and bibliographic registries. Carries `finding.citation` (`cited`, `source`, `reason`, `snippet`, `missing_quote`, `registry`, `hint`). Available on `/review` and `/check`.
- **`math`** — Checks table sums, percentages, rates, and cross-section figures against the document itself. Run via `review` / `reviewFile` (`verifiers: ["math"]`). Clean checks pass silently (0 checks); surfaced issues emit a finding with `finding.math`.
- **`visual`** — Checks figures, charts, and tables in `.pdf` and `.docx` files uploaded to `reviewFile` / `reviewFileAndWait`. Clean checks pass silently (0 checks); surfaced issues emit a finding with `finding.visual`.
- **`logic`** — Checks closed-book logical consistency across the document via `review` / `reviewFile` (`verifiers: ["logic"]`). Clean checks pass silently (0 checks); surfaced issues emit a finding.
- **`reference`** — Checks internal cross-references within a document via `review` / `reviewFile`. Clean checks pass silently (0 checks); surfaced issues emit a finding.

## Authentication & Installation

Set `LENZ_API_KEY` (`lenz_...`, issued at [https://lenz.io/api-credentials](https://lenz.io/api-credentials)):

```bash
export LENZ_API_KEY=lenz_...
npm install lenz-io
```

---

## TypeScript SDK Examples

### 1. Review a Draft or File (`/review`, `/review/file`)

`maxChecks` (integer `>= 1`) caps checks across all verifiers, citations included; omit it to check all extracted statements and citations. Set `suggestEdits: true` to receive both standalone rewrites (`suggestion.rewrite`) and character-offset span edits (`suggestion.edits`).

```ts
import { Lenz, isFlagged } from "lenz-io";

const client = new Lenz(); // reads LENZ_API_KEY

const review = await client.reviewAndWait({
  text: "The EU AI Act entered into force on 1 August 2024. Fines reach 7% of global annual turnover.",
  maxChecks: 30,
  suggestEdits: true,
  language: "auto",
});

console.log(review.result); // clean | needs_review | issues_found | incomplete | unchecked
for (const f of review.findings) {
  if (f.status === "failed" || !isFlagged(f)) continue;
  console.log(`[${f.verifier}/${f.triage}] ${f.verdict} (${f.confidence}): ${f.statement}`);
  if (f.rationale) console.log("  Rationale:", f.rationale);
  if (f.suggestion?.rewrite) console.log("  Rewrite:", f.suggestion.rewrite);
}
console.log("Checks charged:", review.credits.charged);
```

Upload `.docx`, `.pdf` (optional 1-indexed `startPage` / `endPage`), image (`.png`, `.jpg`, `.webp`), or audio (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) files with `reviewFileAndWait`, and export annotated `.docx` or sign-off `.pdf` files with `exportReview`:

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

Items beyond `maxChecks`, or left when a review stopped early, are listed in `review.unchecked` (`{ item_id, verifier, statement, citation, positions }`). `review.pending_verifiers` names verifiers whose discovery did not finish. `continueReviewAndWait` runs both without resubmitting the document:

```ts
if (review.unchecked?.length || review.pending_verifiers?.length) {
  const continued = await client.continueReviewAndWait(review.review_id);
  console.log(continued.continuation?.status, continued.findings.length);
}
```

- `itemIds`: up to 200 `item_id` values from `review.unchecked` or unbilled failed `review.findings`. Cannot be combined with `verifiers`.
- `verifiers`: a subset of the six verifiers to continue.
- `maxChecks`: integer `>= 1`; omit to run all eligible items.
- Poll with `getReview(reviewId, { runId })`; cancel only that run with `cancelReview(reviewId, { runId })`.

### 3. Extract Statements and Check Them (`/extract` → `/check`)

`/check` supports `verifier: "fact"` (default) and `verifier: "citation"` on 1 to 20 items:

```ts
import { Lenz, isFlagged } from "lenz-io";

const client = new Lenz();

const extracted = await client.extract({
  text: llmAnswer,
  focus: "financial figures and launch dates",
  locate: true,
});

if (extracted.statements.length > 0) {
  const checked = await client.checkAndWait({
    verifier: "fact",
    items: extracted.statements.slice(0, 20),
    context: "Q3 2025 earnings summary for Acme Corp.",
    excludeSources: ["example.com"],
    suggestEdits: true,
  });

  for (const f of checked.findings) {
    if (isFlagged(f)) {
      console.log(f.triage, f.verdict, f.statement, f.suggestion?.rewrite);
      for (const s of (f.fact?.sources ?? []).slice(0, 3)) {
        console.log(" -", s.title, s.url);
      }
    }
  }
}
```

### 4. Check Citations Directly (`/check`)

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
  if (isFlagged(f)) {
    console.log(
      f.triage,
      f.verdict,
      f.citation?.cited.url ?? f.citation?.cited.doi ?? f.citation?.cited.reference,
    );
  }
}
```

### 5. Verify Webhooks (`LenzWebhooks`)

```ts
import { LenzWebhooks, isEvent, isFlagged } from "lenz-io";

const webhooks = new LenzWebhooks({ secret: process.env.LENZ_WEBHOOK_SECRET! });
const event = await webhooks.unwrap(request); // WebCrypto; pass raw Request before reading body

if (isEvent(event, "review.completed")) {
  const flagged = event.review.findings.filter(isFlagged);
  console.log(event.reviewId, event.review.result, flagged.length);
} else if (isEvent(event, "review.continuation.completed")) {
  console.log(event.reviewId, event.runId, event.continuation.progress.completed);
} else if (isEvent(event, "check.completed")) {
  const flagged = event.check.findings.filter(isFlagged);
  console.log(event.checkId, event.check.result, flagged.length);
} else if (isEvent(event, "certificate.timestamped")) {
  console.log(event.certificateId ?? event.coverage.certificate_id, event.coverage.status);
} else if (isEvent(event, "certificate.withdrawn")) {
  console.warn(event.certificateId ?? event.coverage.certificate_id, event.coverage.status);
}
```

---

## Pricing (Checks) & Caching

Usage is metered in **checks** (`1 action = 1 check`; wire JSON keeps the field name `credits`).

- **`fact` check**: 1 check per statement checked. Fuller four-stage investigations carry 0 extra checks.
- **`citation` check**: 1 check per citation checked. Unreadable or cached citations cost 0 checks.
- **`math`, `visual`, `logic`, `reference` checks in a review**: 0 checks when clean; 1 check when an issue is surfaced.
- **Standalone `/extract` (`/extract/file`)**: 1 check per uncached call returning at least 1 statement (0 when empty or cached; 1,000 calls/day cap).
- **Failed items & cache hits**: 0 checks. Verdict caching is strictly per-account (24h default TTL, 1h for time-sensitive statements).

## Key Semantics

1. **Branch on `finding.triage` (or `isFlagged(finding)`) and `finding.status`**:
   - `triage` maps 1-to-1 from `verdict`: `Supported` → `ok`, `Partly supported` / `Insufficient evidence` → `review`, `Partly contradicted` / `Contradicted` → `fix`, `Not checked` → `not_checked`.
   - Failed items (`status: "failed"`, e.g. `failure.code === "no_checkable_claim"`) cost 0 checks.
2. **`"Insufficient evidence"`**:
   - Returned when no public or cited record settles the statement (`triage: "review"`, including citation `not_in_source`). It is neither confirmed nor refuted — never treat `"Insufficient evidence"` as `"Contradicted"` (whereas nonexistent targets like `page_not_found` and `doi_not_found` map to `"Contradicted"`).
3. **Languages & Offsets**:
   - 39 ISO 639-1 languages are supported. Pass `language: "auto"` on `review`, `extract`, or `check` to write prose in the input's language while keeping verdict enums in English.
   - Character offsets (`positions`, `suggestion.edits`) are Unicode code points (`Array.from(text).slice(start, end).join("")`), not UTF-16 code units.

## Developer Documentation & OpenAPI

- **Overview**: [https://lenz.io/developers.md](https://lenz.io/developers.md)
- **Quickstart**: [https://lenz.io/docs/quickstart.md](https://lenz.io/docs/quickstart.md)
- **Going to Production**: [https://lenz.io/docs/production.md](https://lenz.io/docs/production.md)
- **Error Reference**: [https://lenz.io/docs/errors.md](https://lenz.io/docs/errors.md)
- **Citation Checks**: [https://lenz.io/docs/citations.md](https://lenz.io/docs/citations.md)
- **Covered Verification**: [https://lenz.io/docs/coverage.md](https://lenz.io/docs/coverage.md)
- **OpenAPI 3.1 Spec**: [https://lenz.io/api/v1/openapi.json](https://lenz.io/api/v1/openapi.json)
