/**
 * Extract factual statements and check them with `/check`.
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

async function main(): Promise<void> {
  const client = new Lenz();

  try {
    // Extract factual statements, then fact-check them with disambiguation
    // context (up to 1,000 chars; identifies scope/entities, never treated
    // as evidence) and excluded domains (up to 20 URLs, DOIs, or domains).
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
