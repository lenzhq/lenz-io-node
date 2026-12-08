/**
 * Verify statements in an LLM response before returning or publishing it.
 *
 * Your pipeline extracts atomic statements from the model output (`extract`)
 * and checks them with `checkAndWait` (up to 20 items per call), branching on
 * `finding.triage` (`"fix"` / `"review"`) to block, rewrite, or route flagged
 * answers to your reviewers. When you also want citations, math, and internal
 * logic checked on the whole answer in one call, pass the text straight to
 * `reviewAndWait`.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/verify-llm-output.ts
 */

import { Lenz } from "lenz-io";
import type { Finding } from "lenz-io";

const LLM_OUTPUT = `
The Eiffel Tower was completed in 1889 and stands 330 meters tall.
It was originally intended to be a temporary structure for the World's Fair.
Today it receives roughly 7 million visitors per year.
`;

async function main(): Promise<void> {
  const client = new Lenz();

  // Step 1: extract atomic statements from the generated answer.
  const extracted = await client.extract({ text: LLM_OUTPUT, locate: true });
  const statements = extracted.statements ?? [];
  console.log(`Extracted ${statements.length} statement(s).\n`);

  // Step 2: check statements in batches of up to 20. Every completed finding
  // returns a unified accuracy verdict (`Accurate`, `Mostly accurate`, `Mixed`,
  // `Mostly inaccurate`, `Inaccurate`, or `No Public Record`) and `triage`
  // (`"fix" | "review" | "ok" | "not_checked"`).
  const findings: Finding[] = [];
  for (let i = 0; i < statements.length; i += 20) {
    const batch = await client.checkAndWait({
      verifier: "fact",
      items: statements.slice(i, i + 20),
      suggestRewrite: true,
    });
    findings.push(...batch.findings);
  }

  for (const f of findings) {
    if (f.status === "failed") {
      console.log(`  [failed] ${f.statement} (${f.failure?.code}: ${f.failure?.hint})`);
      continue;
    }

    const label = (f.verdict ?? "").padEnd(18);
    console.log(`  ${label}  conf=${(f.confidence ?? "").padEnd(6)}  ${f.statement}`);

    if (f.triage === "fix" || f.triage === "review") {
      if (f.rationale) console.log(`    Rationale: ${f.rationale}`);
      if (f.suggestion?.rewrite) {
        console.log(`    Suggested rewrite: ${f.suggestion.rewrite}`);
      }
      const topSource = f.fact?.sources[0];
      if (topSource) {
        console.log(`    Source: ${topSource.title} (${topSource.url})`);
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
