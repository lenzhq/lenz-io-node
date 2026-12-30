# lenz-io

Official Node SDK (v5.0.0) for the [Lenz Accuracy Verification API](https://lenz.io/developers) (`X-Lenz-API-Version: 2027-02-01`) — check the facts, figures, and citations in your work so you can sign off or publish with confidence.

- `review` (`reviewFile`) — review a whole document (plain text, public URL, `.docx`, `.pdf`, `.png`, `.jpg`, `.webp`, `.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) in one async call across six verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`), returning unified `findings[]`, `stats`, `warnings`, `unchecked[]`, and `suggestion` (`rewrite` and `edits`).
- `extract` (`extractFile`) — pull checkable factual statements (`statements[].statement`, `statements[].positions`) out of text, a public URL, or an uploaded file, optionally narrowed with `focus`. Costs 1 check per uncached call returning at least one statement (0 checks when nothing is found or served from cache; 1,000 calls/account/day cap).
- `check` — run `fact` or `citation` on 1 to 20 statements and get back `findings[]` (for `math`, `visual`, `logic`, or `reference`, use `review` / `reviewFile` with `verifiers`). Fact checking is adaptive: returns `200` when settled at once, or `202` queued when a fuller four-stage investigation runs at no extra check cost (`checkAndWait` polls to completion).

Every verifier speaks one unified verdict scale (`Supported | Partly supported | Partly contradicted | Contradicted | Insufficient evidence | Not checked`) with a strict 1-to-1 triage mapping (`ok | review | fix | not_checked`).

Built for teams shipping AI-generated content, client deliverables, or research reports — document and publishing pipelines where primary-source evidence and an audit trail matter. Low-latency chat or voice guardrails do a different job.

## First call

```bash
npm install lenz-io
export LENZ_API_KEY=lenz_...   # from https://lenz.io/api-credentials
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
for (const s of extracted.statements) {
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

`review` extracts the draft's statements and inline citations and checks all of them, or the most check-worthy items up to `maxChecks` (integer `>= 1`) if you set it. It runs the applicable verifiers (`fact`, `citation`, `math`, `logic`, `reference`, plus `visual` on `.docx`/`.pdf` uploads):

```ts
await client.review({
  text: draft,
  maxChecks: 30, // optional cap on total checks across verifiers (>= 1; omit to check everything)
  verifiers: ["fact", "citation", "math"], // optional subset of verifiers
  suggestEdits: true, // compute minimal span replacements in finding.suggestion.edits
  suppliedSources: [{ title: "Internal Q3 Filing", text: "..." }], // optional reference documents
});
```

- **`result`** is the field to branch on once the review ends: `clean`, `needs_review`, `issues_found`, `incomplete` (a check failed), or `unchecked` (the review failed before checking anything).
- **`findings`** lists every checked finding across all verifiers (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) in triage-priority order, or filtered when polled with `{ triage: ["fix", "review"] }`. Clean internal checks (`math`, `visual`, `logic`, `reference`) pass silently without emitting a finding.
- **`stats`** (`Stats | null`) reports unified run-level counters: `triage` (`{ fix, review, ok, not_checked }`), `completed`, `failed`, `unchecked`, `sources`, and `domains`.
- **`warnings`** (`RunWarning[]`) records non-fatal document- or verifier-level warnings (`{ code, verifier, message }`).
- **`unchecked`** (`UncheckedItem[] | null`) lists items left unchecked past `maxChecks` or when the review stopped early (`{ item_id, verifier, statement, citation, positions }`). Check them with `client.continueReviewAndWait(review.review_id)`.
- **`pending_verifiers`** (`VerifierKind[]`) names enabled verifiers whose discovery stage did not finish before the review stopped. Continuing the review resumes discovery for them.
- **`continuation`** (`ReviewContinuation | null`) reports the active or most recent continuation run (`run_id`, `status`, `progress`, `credits.charged`, `failure`).
- **`positions`** on each finding or `unchecked` item marks where the draft makes the statement (`{ start, end, text }`, Unicode code points: `Array.from(text).slice(start, end).join("")`).

**Suggested edits.** `suggestEdits: true` returns minimal draft replacements in `finding.suggestion.edits`. Offsets all index the text you sent, so apply every finding's edits together from the end back:

```ts
const review = await client.reviewAndWait({ text: draft, suggestEdits: true });
const edits = review.findings
  .flatMap((f) => f.suggestion?.edits ?? [])
  .sort((a, b) => b.start - a.start);
const chars = Array.from(draft); // code points
let takenFrom = chars.length;
for (const e of edits) {
  if (e.end <= takenFrom && chars.slice(e.start, e.end).join("") === e.text) {
    chars.splice(e.start, e.end - e.start, ...Array.from(e.replacement));
    takenFrom = e.start;
  }
}
const edited = chars.join("");
```

**Continuing a review.** `continueReviewAndWait` checks what a finished review left open without resubmitting the document (`itemIds` or `verifiers`, optional `maxChecks >= 1`):

```ts
const continued = await client.continueReviewAndWait(review.review_id);
```

**Listing, exporting, and deleting reviews.**

```ts
import { readFile, writeFile } from "node:fs/promises";

// List reviews (paginated or async iterator)
const page = await client.listReviews({ page: 1, pageSize: 20, status: "completed" });
for await (const r of client.listAllReviews({ pageSize: 50, status: "completed" })) {
  console.log(r.review_id, r.result);
}

// Upload a document, image, or audio file and wait
const docxBytes = await readFile("report.docx");
const fileReview = await client.reviewFileAndWait(docxBytes, { filename: "report.docx" });

// Export annotated .docx or sign-off .pdf
const doc = await client.exportReview(fileReview.review_id, { format: "docx" });
await writeFile(doc.filename, doc.data);

// Delete idempotently (true on 200 or 404)
await client.deleteReview(fileReview.review_id);
```

A runnable version is in [`examples/core/review-draft.ts`](examples/core/review-draft.ts).

## Extract statements and check with a verifier

Use `extract` (`POST /api/v1/extract`, `POST /api/v1/extract/file`) to pull checkable factual statements (`extracted.statements`) from text, URLs, or files, and `check` (`POST /api/v1/check`, `GET /api/v1/checks/{check_id}`, `POST /api/v1/checks/{check_id}/cancel`) to run `fact` or `citation` on 1 to 20 items:

```ts
const extracted = await client.extract({
  text: "The Great Wall of China is visible from space. Water boils at 100°C at sea level.",
  locate: true,
});
for (const s of extracted.statements) {
  console.log(s.statement, s.positions);
}

const check = await client.checkAndWait({
  verifier: "fact",
  items: extracted.statements.slice(0, 20),
  context: "General astronomy and physics statements",
  excludeSources: ["example-blog.com"],
  suggestEdits: true,
});
for (const f of check.findings) {
  console.log(f.verifier, f.triage, f.verdict, f.confidence, f.statement);
  if (f.suggestion?.rewrite) console.log("  Suggested rewrite:", f.suggestion.rewrite);
}
```

Key options on `check` and `checkAndWait`:

- **`verifier`**: `"fact"` (default — adaptive multi-model verification against external primary sources) or `"citation"` (URLs, DOIs, statutes, cases). For `"math"`, `"visual"`, `"logic"`, or `"reference"`, call `review` / `reviewFile` with `verifiers`.
- **`context`** (top-level or per-item `items[i].context`): brief entity/scope disambiguation (up to 1,000 characters, never treated as evidence; `fact` only).
- **`excludeSources`**: up to 20 URLs, DOIs, or bare domains excluded from search evidence (`fact` only).
- **`suppliedSources`**: up to 50 caller-supplied reference documents (`{ text, title, url, doi, cite }`).

See [`examples/core/check.ts`](examples/core/check.ts).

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

A runnable version is in [`examples/core/citecheck.ts`](examples/core/citecheck.ts).

## Quickstart — the canonical integration

Use `reviewAndWait` when you have a complete draft and want Lenz to extract statements and citations, run all applicable verifiers, and compute inline edit spans in one call. Compose `extract` and `checkAndWait` when your pipeline selects, filters, or batches statements itself:

```ts
import { Lenz, isFlagged, type Finding } from "lenz-io";

const client = new Lenz({ apiKey: "lenz_..." });

const out = await client.extract({ text: llmOutput, locate: true, language: "auto" });
const statements = out.statements;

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

## How verification works

A `fact` check runs four stages across multiple models from independent vendors:

`Framing → Research → Panel Review → Conclusion`

1. **Framing** — rewrites the input as a precise, falsifiable statement so the system evaluates what is actually asserted.
2. **Research** — queries primary web, academic, legal, financial, and statistical sources and selects evidence for authority, recency, and relevance rather than model memory.
3. **Panel Review** — three independent reviewers on models from different vendors score the same verified evidence on source quality, evidence fit, and claim precision (adding tie-breaker seats when the panel splits).
4. **Conclusion** — synthesizes the evidence and reviewer scores into a unified verdict, confidence band, rationale, citations, and an auditable report at `finding.fact.url`.

## Quickstart demo

```ts
import { Lenz } from "lenz-io";

const client = new Lenz({ apiKey: "lenz_..." });

const res = await client.checkAndWait({
  verifier: "fact",
  items: ["Sharks don't get cancer"],
});
const f = res.findings[0]!;
console.log(f.verdict, f.triage, f.confidence, f.rationale);
// Contradicted fix high ...

for (const source of (f.fact?.sources ?? []).slice(0, 3)) {
  console.log(" -", source.title, source.url);
}
```

Repeated checks of the same statement on your account hit your per-account verdict cache (**24 hours** default, **1 hour** for time-sensitive statements) and return near-instantly at **0 checks**.

## What you get on the client

- **`client.review(...)`** / **`client.reviewAndWait(...)`** — review plain text or a public `http(s)` URL across all applicable verifiers (`fact`, `citation`, `math`, `logic`, `reference`).
- **`client.reviewFile(file, ...)`** / **`client.reviewFileAndWait(file, ...)`** — upload `.docx`, `.pdf` (optional 1-indexed `startPage` / `endPage`), image (`.png`, `.jpg`, `.webp`), or audio (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.webm`) up to 10 MB, including `visual` checks on `.docx` / `.pdf` exhibits.
- **`client.continueReview(reviewId, ...)`** / **`client.continueReviewAndWait(reviewId, ...)`** — check remaining `unchecked[]` items, unbilled failed findings, and `pending_verifiers`.
- **`client.getReview(reviewId, { triage, runId })`**, **`client.waitForReview(reviewId)`**, **`client.listReviews(...)`**, **`client.listAllReviews(...)`**, **`client.exportReview(reviewId, { format })`**, **`client.cancelReview(reviewId, { runId })`**, **`client.deleteReview(reviewId)`**.
- **`client.extract(...)`** / **`client.extractFile(file, ...)`** — extract checkable `statements[]` with optional `context`, `focus`, `locate`, and `language`.
- **`client.check(...)`** / **`client.checkAndWait(...)`**, **`client.getCheck(checkId)`**, **`client.cancelCheck(checkId)`**, **`client.listChecks(...)`**, **`client.deleteCheck(checkId)`** — run `fact` or `citation` checks on 1 to 20 items.
- **`client.listCertificates(...)`** / **`client.getCertificate(certificateId)`** — list and download Covered Verification signed warranty certificates.
- **`client.usage()`** — check balance (`credits`), per-action prices (`costs`), daily `extract` counter, and `has_webhook_secret`.
- **`client.withOptions({ apiKey, signal, timeoutMs, maxRetries, headers })`** — lightweight client copy for per-request signals or multi-tenant credentials.

## Unified verdict scale & 1-to-1 triage

Every verifier (`fact`, `citation`, `math`, `visual`, `logic`, `reference`) returns the same six verdict values with a deterministic 1-to-1 triage mapping (also exported via `VERDICT_TRIAGE`, `triageForVerdict()`, `isFlagged()`, and `isInsufficientEvidence()`):

| Verdict                 | Triage        | Meaning                                                                                                                                                             |
| ----------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Supported`             | `ok`          | Evidence / cited source supports the statement.                                                                                                                     |
| `Partly supported`      | `review`      | Partly supported or requires qualification; review before publishing.                                                                                               |
| `Insufficient evidence` | `review`      | No public or cited record settles the statement (including citation `not_in_source`).                                                                               |
| `Partly contradicted`   | `fix`         | Materially inaccurate or partially contradicted by evidence (including citation `metadata_mismatch`); fix before publishing.                                        |
| `Contradicted`          | `fix`         | Directly contradicted by primary evidence or the cited source (including citation `quote_not_in_source`, `page_not_found`, `doi_not_found`); fix before publishing. |
| `Not checked`           | `not_checked` | Could not be checked (e.g. blocked or unreadable source).                                                                                                           |

Run-level `result`: `incomplete` (any finding failed) → `issues_found` (`triage.fix > 0`) → `needs_review` (`triage.review > 0`) → `clean` (`triage.ok > 0`) → `unchecked` (nothing checked).

## Webhooks

Verify HMAC-SHA256 signatures and narrow typed events with `LenzWebhooks` and `isEvent`:

```ts
import { LenzWebhooks, isEvent, isFlagged } from "lenz-io";

const webhooks = new LenzWebhooks({ secret: process.env.LENZ_WEBHOOK_SECRET! });
const event = await webhooks.unwrap(request); // WebCrypto: works on Node, Workers, Deno, Bun

if (isEvent(event, "review.completed")) {
  const flagged = event.review.findings.filter(isFlagged);
  console.log(event.reviewId, event.review.result, flagged.length);
} else if (isEvent(event, "review.continuation.completed")) {
  console.log(event.reviewId, event.runId, event.continuation.progress.completed);
} else if (isEvent(event, "check.completed")) {
  console.log(event.checkId, event.check.result, event.check.findings.length);
} else if (isEvent(event, "certificate.timestamped")) {
  console.log(event.certificateId ?? event.coverage.certificate_id, event.coverage.status);
} else if (isEvent(event, "certificate.withdrawn")) {
  console.warn("Withdrawn:", event.certificateId ?? event.coverage.certificate_id);
}
```

Supported webhook event kinds:

- `review.completed`, `review.failed`, `review.cancelled`
- `review.continuation.completed`, `review.continuation.failed`, `review.continuation.cancelled`
- `check.completed`, `check.failed`, `check.cancelled`
- `certificate.timestamped`, `certificate.withdrawn`

Runnable handlers: [`examples/core/express-webhook.ts`](examples/core/express-webhook.ts), [`examples/core/hono-webhook.ts`](examples/core/hono-webhook.ts), and [`examples/core/nextjs-webhook.ts`](examples/core/nextjs-webhook.ts).

## Stopping a run & aborting calls

- **`cancelReview(reviewId, { runId? })`** and **`cancelCheck(checkId)`** stop in-flight work idempotently. Cancelled runs are billed only for items already completed.
- Every method accepts **`signal?: AbortSignal`** (throws `LenzAbortError` carrying `idempotencyKey`, `reviewId`, `runId`, or `checkId`).
- Waits (`reviewAndWait`, `reviewFileAndWait`, `continueReviewAndWait`, `waitForReview`, `checkAndWait`) accept **`cancelOnAbort: true`** to send a best-effort server cancel within 5s when `signal` fires.

## Errors

All HTTP errors map through `mapResponseToError` to typed subclasses of `LenzError` (carrying `statusCode`, `code`, `requestId`, `retryable`, `body`, `headers`, `servedVersion`, and `idempotencyKey`):

- `LenzAuthError` (`401`/`403`), `LenzMissingKeyError`, `LenzInvalidKeyError`
- `LenzQuotaExceededError` (`402` — `remaining`, `creditBalance`, `cost`, `requested`, `resetsAt`, `upgradeUrl`)
- `LenzNotFoundError` (`404`)
- `LenzGoneError` (`410` — `purgedAt`, `content_expired` / `purged`)
- `LenzValidationError` (`422` and local pre-flight validation with `USAGE_ERROR_CODES` and `param`)
- `LenzRateLimitError` (`429` — `retryAfter`, `limit`, `upgradeUrl`)
- `LenzUpstreamUnavailableError` (`503` `upstream_unavailable` / `capacity`)
- `LenzAPIError` (`5xx`), `LenzInvalidResponseError`, `LenzConnectionError`, `LenzRequestTimeoutError`
- `LenzApiVersionError` (server responded with an `X-Lenz-API-Version` other than `2027-02-01`)
- `ReviewFailedError`, `ReviewTimeoutError`, `CheckFailedError`, `CheckTimeoutError`, `LenzPipelineError`, `LenzTimeoutError`
- `LenzWebhookSignatureError`
- `LenzAbortError` (not a `LenzError`; `name === "AbortError"`)

## Compatibility

- Node `>= 22.12.0` (ESM + CJS), Cloudflare Workers (`workerd`), Vercel Edge (`edge-light`), Deno, Bun, and browser bundlers (`browser` export omits webhook signing helpers).
- API protocol: `X-Lenz-API-Version: 2027-02-01`.

## License

MIT — see [`LICENSE`](LICENSE).
