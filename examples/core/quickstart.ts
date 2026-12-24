/**
 * Lenz quickstart — review a whole draft, or compose `/extract` and `/check`.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/quickstart.ts
 *
 * Three endpoints cover the integration surface:
 *   - `review` checks a whole document across six verifiers (`fact`,
 *     `citation`, `math`, `visual`, `logic`, `reference`) up to `maxChecks` (default 30)
 *     and returns unified `findings[]` plus any `unchecked[]` items.
 *   - `extract` pulls atomic `statements[]` out of text, URLs, or files
 *     (1 check when at least one statement is returned and not cached; 0 when
 *     none are found or cached).
 *   - `check` runs one verifier on 1 to 20 items and returns `findings[]`
 *     (1 check per fact statement or citation checked; fuller fact
 *     investigations carry 0 extra checks).
 *
 * Verdict caching is scoped per account (24h default, 1h for time-sensitive
 * statements); cache hits cost 0 checks. Use webhooks for production async
 * workflows.
 */

import { Lenz, isFlagged } from "lenz-io";

async function main(): Promise<void> {
  const client = new Lenz();

  // 1. Review a whole draft in one call across facts, citations, math, and logic.
  const review = await client.reviewAndWait({
    text: "Voyager 1 was launched in 1977. Humans use only 10% of their brains.",
    maxChecks: 30,
    suggestEdits: true,
  });

  console.log(`Review result: ${review.result}`); // clean | needs_review | issues_found | incomplete | unchecked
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
    if (f.status === "failed") continue;
    const flagged = isFlagged(f);
    const tag = (f.triage ?? (flagged ? "issue" : "ok")).toUpperCase();
    console.log(`  [${tag}] (${f.verifier}) ${f.verdict}: ${f.statement}`);
    if (flagged && f.suggestion?.rewrite) {
      console.log(`    Rewrite: ${f.suggestion.rewrite}`);
    }
  }
  console.log(`Checks charged: ${review.credits.charged}\n`);

  // 2. Or compose `extract` -> `check` when your pipeline filters or routes
  //    statements before checking them.
  const extracted = await client.extract({
    text: "Sharks don't get cancer. The Eiffel Tower is 330 meters tall.",
  });
  const statements = extracted.statements ?? [];
  console.log(`Extracted ${statements.length} statement(s):`);
  for (const s of statements) console.log(`  - ${s.statement}`);
  console.log("");

  if (statements.length > 0) {
    const checked = await client.checkAndWait({
      verifier: "fact",
      items: statements.slice(0, 20),
      suggestEdits: true,
    });

    for (const f of checked.findings) {
      if (f.status === "failed") {
        console.log(`${f.statement} -> failed (${f.failure?.code})`);
        continue;
      }
      console.log(`Verdict: ${f.verdict} (confidence: ${f.confidence}, triage: ${f.triage})`);
      if (f.rationale) console.log(`Rationale: ${f.rationale}`);
      for (const source of (f.fact?.sources ?? []).slice(0, 3)) {
        console.log(`  - ${source.title}: ${source.url}`);
      }
      console.log("");
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
