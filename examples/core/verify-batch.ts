/**
 * Verify up to 20 claims in parallel on legacy `/verify/batch`.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/verify-batch.ts
 *
 * For new integrations, prefer `client.checkAndWait({ verifier: "fact", items })`
 * (see `examples/core/check.ts`), which checks 1 to 20 statements and returns
 * unified `findings[]`.
 *
 * `verifyBatchAndWait` submits up to 20 claims in one call, polls every item to
 * completion, and returns a `BatchItemResult` per claim in input order without
 * throwing when an individual item fails.
 */

import { Lenz } from "lenz-io";

async function main(): Promise<void> {
  const client = new Lenz();

  const results = await client.verifyBatchAndWait(
    {
      claims: [
        { text: "Sharks don't get cancer" },
        { text: "The Eiffel Tower is 330m tall" },
        { text: "Humans only use 10% of their brains" },
      ],
    },
    { timeoutMs: 180_000 },
  );

  for (const r of results) {
    if (r.status === "completed" && r.verification) {
      console.log(
        `[completed] ${r.claim} -> ${r.verification.verdict} (${r.verification.lenz_score})`,
      );
    } else if (r.status === "failed") {
      const d = r.status_detail;
      const reason = d?.failure?.detail ?? d?.failure?.code ?? "unknown";
      console.log(`[failed]    ${r.claim} -> ${reason}`);
    } else {
      // needs_input (resolve with client.select) or timeout (poll later)
      console.log(`[${r.status}] ${r.claim}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
