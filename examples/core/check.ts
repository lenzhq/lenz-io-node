/**
 * Extract factual statements and check them with `/check`, then continue a
 * `/review` to check the items it left open.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/check.ts
 *
 * `check` runs one verifier (`"fact"` or `"citation"`) on 1 to 20 items and
 * returns `findings[]`. It settles on the initial response when possible and
 * runs asynchronously when a fuller fact investigation is needed (at 0 extra
 * checks) — `checkAndWait` handles both. For `math` or `logic`, use `review`
 * with `verifiers: ["math"]` or `verifiers: ["logic"]`.
 *
 * Pricing: 1 check per statement or citation checked. Failed or cached items
 * cost 0 checks. The wire field `check.credits.charged` reports checks spent.
 */

import { CheckFailedError, CheckTimeoutError, Lenz, isFlagged } from "lenz-io";

const PASSAGE = `
Acme Corp reported Q3 2025 revenue of $420 million, according to internal notes.
Voyager 1 was launched by NASA in 1977 and has entered interstellar space.
`;

const DRAFT = `
The EU AI Act entered into force on 1 August 2024. General-purpose AI rules
applied from 2 August 2025. Fines for prohibited practices reach up to 7% of
global annual turnover. Voyager 1 launched in 1977.
`;

async function main(): Promise<void> {
  const client = new Lenz();

  try {
    // 1. Extract factual statements, then fact-check them with disambiguation
    //    context (up to 1,000 chars; identifies scope/entities, never treated
    //    as evidence) and excluded domains (up to 20 URLs, DOIs, or domains).
    const extracted = await client.extract({ text: PASSAGE, locate: true });
    const statements = extracted.statements ?? [];
    console.log(`Extracted ${statements.length} statement(s).`);

    if (statements.length > 0) {
      const checked = await client.checkAndWait({
        verifier: "fact",
        items: statements.slice(0, 20),
        context: "Quarterly investor briefing comparing aerospace history and Acme Corp.",
        excludeSources: ["wikipedia.org"],
        suggestEdits: true,
      });

      console.log(`Check result: ${checked.result}`);
      for (const w of checked.warnings ?? []) {
        console.warn(`Warning [${w.code}]: ${w.message}`);
      }
      for (const f of checked.findings) {
        if (f.status === "failed") {
          console.log(`  [failed] ${f.statement} (${f.failure?.code})`);
          continue;
        }
        const flagged = isFlagged(f);
        const tag = (f.triage ?? (flagged ? "issue" : "ok")).toUpperCase();
        console.log(`  [${tag}] ${f.verdict} (${f.confidence}): ${f.statement}`);
        if (f.rationale) console.log(`    ${f.rationale}`);
        if (flagged && f.suggestion?.rewrite) {
          console.log(`    Suggested rewrite: ${f.suggestion.rewrite}`);
        }
        if (f.fact?.coverage?.status === "covered") {
          console.log(`    Warranted certificate: ${f.fact.coverage.certificate_id}`);
        }
      }
      console.log(`Checks charged: ${checked.credits.charged}\n`);
    }

    // 2. Review a draft with a tight `maxChecks` budget, then continue it on
    //    the remaining `review.unchecked` items. A continuation keeps the
    //    review's language and sources, and new findings join the review.
    //    Omit `itemIds` to run everything left.
    const review = await client.reviewAndWait({ text: DRAFT, maxChecks: 2 });
    const remaining = review.unchecked ?? [];
    console.log(
      `Review ${review.review_id} checked ${review.findings.length} item(s); ${remaining.length} unchecked.`,
    );

    const itemIds = remaining
      .filter((item) => item.verifier === "fact")
      .flatMap((item) => (item.item_id ? [item.item_id] : []))
      .slice(0, 200);
    if (itemIds.length > 0) {
      const continued = await client.continueReviewAndWait(review.review_id, { itemIds });
      const run = continued.continuation;
      console.log(
        `Continuation ${run?.status ?? "not needed"}: ${run?.progress.completed ?? 0} more item(s) checked.`,
      );
    }
  } catch (exc) {
    if (exc instanceof CheckTimeoutError) {
      console.log(`Still running; read later with client.getCheck("${exc.checkId}")`);
    } else if (exc instanceof CheckFailedError) {
      console.log(`Check failed: ${exc.check.failure?.code} (${exc.fix})`);
    } else {
      throw exc;
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
