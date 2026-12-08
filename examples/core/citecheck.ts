/**
 * Check citations against their sources: does each URL, DOI, or legal citation
 * exist and support what the statement says?
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/citecheck.ts
 *
 * Prefer `checkAndWait({ verifier: "citation", items })` for statement–source
 * pairs, or `reviewAndWait({ text })` to check citations alongside facts, math,
 * and logic in a whole draft. (Legacy `citecheckAndWait` remains available for
 * existing `/api/v1/citecheck` callers.)
 *
 * Pricing: 1 check per citation checked; unreadable or cached citations cost 0
 * checks.
 */

import { CheckFailedError, CheckTimeoutError, Lenz } from "lenz-io";

const draft = `
Water boils at 100 degrees Celsius at sea level
(https://en.wikipedia.org/wiki/Boiling_point). Diamond sensors can measure
temperature inside a living cell (doi:10.1038/nature12373).
`;

async function main(): Promise<void> {
  const client = new Lenz();
  try {
    // 1. Structured statement–source pairs (`url`, `doi`, or legal `cite`).
    const checked = await client.checkAndWait({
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
      ],
    });

    console.log(`Pairs result: ${checked.result}`); // clean | needs_review | issues_found | incomplete | unchecked
    for (const f of checked.findings) {
      const target = f.citation?.cited.url ?? f.citation?.cited.doi ?? f.citation?.cited.reference;
      if (f.status === "failed") {
        console.log(`  Not checked: ${target} (${f.failure?.code})`);
      } else if (f.triage === "fix" || f.triage === "review") {
        console.log(`- [${f.triage}] ${f.verdict}: ${target} for "${f.statement}"`);
        if (f.rationale) console.log(`  ${f.rationale}`);
      } else {
        console.log(`  ${f.verdict}: ${target}`);
      }
    }

    // 2. Whole draft: `reviewAndWait` reads inline links, DOIs, and reference
    //    lists directly from the text.
    const review = await client.reviewAndWait({ text: draft, maxChecks: 20 });
    const citationIssues = review.findings.filter(
      (f) => f.verifier === "citation" && (f.triage === "fix" || f.triage === "review"),
    );
    console.log(
      `Draft review result: ${review.result} (${citationIssues.length} flagged citation(s))`,
    );
  } catch (exc) {
    if (exc instanceof CheckTimeoutError) {
      console.log(`Still running; read it later with client.getCheck("${exc.checkId}")`);
    } else if (exc instanceof CheckFailedError) {
      console.log(`Check failed: ${exc.check.failure?.code} (${exc.fix})`);
    } else {
      throw exc;
    }
  }
}

main().catch((err) => {
  console.error(String(err));
  process.exit(1);
});
