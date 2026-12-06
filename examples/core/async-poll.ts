/**
 * Async submit + poll — get a result without webhooks.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/async-poll.ts
 *
 * For new integrations, prefer `client.check({ items, wait: false })` +
 * `client.getCheck(checkId)` (or `client.checkAndWait`) and `client.review` +
 * `client.getReview(reviewId)` (or `client.reviewAndWait`).
 *
 * On legacy `/verify`, `verify()` returns a `task_id` immediately and `wait()`
 * polls `getStatus(taskId)` with backoff until the run terminates. Use
 * webhooks for production async workflows.
 */

import { Lenz } from "lenz-io";

async function main(): Promise<void> {
  const client = new Lenz();

  // 1. Submit — returns a task_id immediately while the pipeline runs async.
  const task = await client.verify({ claim: "Sharks don't get cancer" });
  console.log(`Submitted: ${task.task_id}`);

  // 2. Block on the task until it terminates. Accepts the TaskAccepted
  //    object directly, or task.task_id.
  const verification = await client.wait(task, { timeoutMs: 180_000 });

  console.log(`Verdict: ${verification.verdict} (lenz_score ${verification.lenz_score})`);
  console.log(`Summary: ${verification.executive_summary}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
