/**
 * Verdict and triage helpers for the unified 2027-02-01 verdict scale.
 * They need no crypto, so the browser entry exports them too.
 */

import type { FindingTriage, Verdict } from "./types.js";

/**
 * 1-to-1 mapping from each unified verdict label to its server triage bucket:
 *
 * - `"Supported"` → `"ok"`
 * - `"Partly supported"` → `"review"`
 * - `"Insufficient evidence"` → `"review"`
 * - `"Partly contradicted"` → `"fix"`
 * - `"Contradicted"` → `"fix"`
 * - `"Not checked"` → `"not_checked"`
 */
export const VERDICT_TRIAGE: Readonly<Record<Verdict, FindingTriage>> = Object.freeze({
  Supported: "ok",
  "Partly supported": "review",
  "Partly contradicted": "fix",
  Contradicted: "fix",
  "Insufficient evidence": "review",
  "Not checked": "not_checked",
});

/**
 * Return the canonical triage bucket for a unified verdict label, or `null`
 * when `verdict` is absent or not one of the six canonical labels.
 */
export function triageForVerdict(verdict: string | null | undefined): FindingTriage | null {
  if (!verdict) return null;
  return Object.prototype.hasOwnProperty.call(VERDICT_TRIAGE, verdict)
    ? VERDICT_TRIAGE[verdict as Verdict]
    : null;
}

/**
 * `true` when the finding completed with `verdict: "Insufficient evidence"`:
 * no public or cited record settles the statement (including citation
 * `not_in_source`, `page_not_found`, and `doi_not_found`).
 */
export function isInsufficientEvidence(v: { verdict?: string | null } | null | undefined): boolean {
  return v?.verdict === "Insufficient evidence";
}

/**
 * `true` when a finding needs attention (`triage` is `"fix"` or `"review"`).
 */
export function isFlagged(finding: { triage?: string | null } | null | undefined): boolean {
  if (!finding) return false;
  return finding.triage === "fix" || finding.triage === "review";
}

/**
 * Internal boundary validator: verifies that every element of `findings` is a
 * plain object and that every completed finding carries a canonical `2027-02-01`
 * `verdict` matching its 1-to-1 `triage` bucket in {@link VERDICT_TRIAGE}.
 */
export function hasValidFindings(findings: unknown): boolean {
  if (!Array.isArray(findings)) return false;
  for (const item of findings) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return false;
    const f = item as Record<string, unknown>;
    if (f["status"] === "completed") {
      const verdict = f["verdict"];
      if (typeof verdict !== "string") return false;
      const expectedTriage = triageForVerdict(verdict);
      if (expectedTriage === null || f["triage"] !== expectedTriage) return false;
    } else if (f["verdict"] !== null && f["verdict"] !== undefined) {
      if (typeof f["verdict"] !== "string") return false;
      const expectedTriage = triageForVerdict(f["verdict"]);
      if (expectedTriage === null) return false;
      if (f["triage"] !== null && f["triage"] !== undefined && f["triage"] !== expectedTriage) {
        return false;
      }
    }
  }
  return true;
}
