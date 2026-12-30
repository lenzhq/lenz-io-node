/**
 * Async submit + poll — get a result without webhooks.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/async-poll.ts
 *
 * `check({ items, wait: false })` returns a `check_id` immediately while the
 * check runs asynchronously; poll `getCheck(checkId)` respecting
 * `poll_after_seconds` until the status is terminal (`completed`, `failed`, or
 * `cancelled`). For a single-call helper that polls for you, use
 * `client.checkAndWait(...)` (or `client.reviewAndWait(...)` for whole drafts).
 * Use webhooks for production async workflows.
 */

import { Lenz } from "lenz-io";

async function main(): Promise<void> {
  const client = new Lenz();

  // 1. Submit — `wait: false` returns a check_id immediately while the check runs async.
  let current = await client.check({
    verifier: "fact",
    items: ["Sharks don't get cancer"],
    suggestEdits: true,
    wait: false,
  });
  console.log(`Submitted: ${current.check_id} (${current.status})`);

  // 2. Poll GET /checks/{check_id} until terminal.
  while (current.status === "queued" || current.status === "running") {
    const delayMs = Math.max(2, current.poll_after_seconds ?? 2) * 1000;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    current = await client.getCheck(current.check_id);
  }

  console.log(`Status: ${current.status} (result: ${current.result})`);
  for (const f of current.findings) {
    console.log(`  [${f.triage}] ${f.verdict} (${f.confidence}): ${f.statement}`);
    if (f.rationale) console.log(`    ${f.rationale}`);
    if (f.suggestion?.rewrite) console.log(`    Suggested rewrite: ${f.suggestion.rewrite}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
