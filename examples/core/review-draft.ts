/**
 * Review a draft in one call across facts, citations, math, and logic, with
 * suggested edits on flagged statements.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/review-draft.ts
 *
 * `maxChecks` (>= 1; omit to check everything) caps checks across all verifiers,
 * citations included. Fact and citation checks cost 1 check per item checked; `math`,
 * `visual` (on `reviewFile`), `logic`, and `reference` cost 0 checks when clean and 1 check
 * when an issue is surfaced. `review.credits.charged` reports checks spent.
 *
 * `continueReviewAndWait` then checks anything the review left open, without
 * resubmitting the draft.
 */

import { Lenz, ReviewFailedError, ReviewTimeoutError, isFlagged } from "lenz-io";

const draft = `
The EU AI Act entered into force on 1 August 2024, and its obligations for
general-purpose models applied from 2 August 2025. Fines for prohibited
practices reach 7% of global annual turnover.
`;

async function main(): Promise<void> {
  const client = new Lenz();
  try {
    const review = await client.reviewAndWait(
      { text: draft, maxChecks: 30, suggestEdits: true },
      {
        onUpdate: (r) => console.log(`... ${r.status}: ${r.findings.length} finding(s)`),
      },
    );
    console.log(`Result: ${review.result}`); // clean | needs_review | issues_found | incomplete | unchecked
    if (review.stats) {
      const t = review.stats.triage;
      console.log(
        `Stats: ${review.stats.completed ?? 0} completed (${t?.fix ?? 0} fix, ${t?.review ?? 0} review, ${review.stats.unchecked} unchecked)`,
      );
    }
    for (const w of review.warnings ?? []) {
      console.warn(`Warning [${w.code}]: ${w.message}`);
    }

    for (const f of review.findings) {
      if (f.status === "failed") {
        console.log(`  Not checked (${f.verifier}): ${f.statement} (${f.failure?.code})`);
        continue;
      }
      if (!isFlagged(f)) continue;

      console.log(
        `- [${f.verifier}/${f.triage ?? "issue"}] ${f.verdict} (${f.confidence}): ${f.statement}`,
      );
      if (f.rationale) console.log(`  Rationale: ${f.rationale}`);
      if (f.suggestion?.rewrite) {
        console.log(`  Suggested rewrite: ${f.suggestion.rewrite}`);
      }
    }

    console.log(`Checks charged: ${review.credits.charged}`);

    // Check what the review left open: unchecked items, plus any verifier whose
    // discovery did not finish. `maxChecks` caps this run on its own.
    if (review.unchecked?.length || review.pending_verifiers?.length) {
      const continued = await client.continueReviewAndWait(review.review_id, { maxChecks: 10 });
      const run = continued.continuation;
      console.log(
        `Continuation ${run?.status ?? "not needed"}: ${run?.progress.completed ?? 0} item(s) completed, ${continued.unchecked?.length ?? 0} still unchecked`,
      );
      console.log(`Checks charged by the continuation: ${run?.credits.charged ?? 0}`);
    }
  } catch (exc) {
    if (exc instanceof ReviewTimeoutError) {
      // Still running on the server: read it later, never resubmit it.
      console.log(`Still running; read it later with client.getReview("${exc.reviewId}")`);
    } else if (exc instanceof ReviewFailedError) {
      console.log(`Review failed: ${exc.review.failure?.code} (${exc.hint})`);
    } else {
      throw exc;
    }
  }
}

main().catch((err) => {
  console.error(String(err));
  process.exit(1);
});
