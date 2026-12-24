/**
 * Since 3.2, a top-level call's result has `httpStatus: number` and
 * `headers: Record<string, string>` (`Result<T>`), so an adapter reads them
 * with no guard; nested objects, a wait's verification and a batch wait's
 * rows keep them optional. Compiled by `type-compat.test.ts`; never run.
 */

import {
  Lenz,
  type Check,
  type CheckResult,
  type Result,
  type ResultMeta,
  type ReviewFull,
  type ReviewIssues,
  type ReviewListItem,
  type RunProgress,
  type RunWarning,
  type Stats,
  type TaskAccepted,
  type Verification,
} from "../../src/index.js";

function meta(m: ResultMeta): [number, Record<string, string>] {
  return [m.httpStatus, m.headers];
}

export async function topLevel(c: Lenz): Promise<void> {
  meta(await c.verify({ claim: "a" }));
  meta(await c.extract({ text: "a" }));
  meta(await c.assess({ claim: "a" }));
  meta(await c.select("t1", { claims: ["a"] }));
  meta(await c.cancel("t1"));
  meta(await c.usage());
  meta(await c.review({ text: "Draft." }));
  meta(await c.getReview("r1"));
  meta(await c.getReview("r1", { view: "issues" }));
  meta(await c.cancelReview("r1"));
  meta(await c.reviewAndWait({ text: "Draft." }));
  meta(await c.citecheck({ text: "Draft." }));
  meta(await c.getCitecheck("c1"));
  meta(await c.cancelCitecheck("c1"));
  meta(await c.citecheckAndWait({ text: "Draft." }));
  meta(await c.verifications.get("abcd1234"));
  meta(await c.verifications.list());
  meta(await c.verifications.getCertificate("abcd1234"));

  // A Result is still the plain type, for code that names it.
  const task: TaskAccepted = await c.verify({ claim: "a" });
  void task;
  const typed: Result<TaskAccepted> = await c.verify({ claim: "a" });
  const status: number = typed.httpStatus;
  const location: string | undefined = typed.headers["location"];
  const replayed: boolean | undefined = typed.idempotentReplayed;
  void status;
  void location;
  void replayed;
}

export async function nestedStayOptional(c: Lenz): Promise<void> {
  const out = await c.assess({ claim: "a" });
  // @ts-expect-error -- a row is nested: its httpStatus is optional.
  meta(out.claims[0]!);
  const v: Verification = await c.wait("t1");
  // @ts-expect-error -- a wait's verification is nested in the final poll.
  meta(v);
  const rows = await c.verifyBatchAndWait({ claims: [{ claim: "a" }] });
  void rows;
}

export async function runProgressStatsWarnings(
  full: ReviewFull,
  issues: ReviewIssues,
  item: ReviewListItem,
  check: Check,
  checkResult: CheckResult,
): Promise<void> {
  const p1: RunProgress | null | undefined = full.progress;
  const p2: RunProgress | null | undefined = issues.progress;
  const p3: RunProgress | null | undefined = check.progress;
  const s1: Stats | null | undefined = full.stats;
  const s2: Stats | null | undefined = issues.stats;
  const s3: Stats | null | undefined = item.stats;
  const s4: Stats | null | undefined = checkResult.stats;
  const w1: RunWarning[] | undefined = full.warnings;
  const w2: RunWarning[] | undefined = issues.warnings;
  const w3: RunWarning[] | undefined = check.warnings;
  void [p1, p2, p3, s1, s2, s3, s4, w1, w2, w3];
}
