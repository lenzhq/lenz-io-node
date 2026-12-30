/**
 * Unified 5-verdict scale + "Not checked" and strict 1-to-1 triage mapping
 * across all six verifiers (`2027-02-01`).
 */

import { describe, expect, expectTypeOf, it } from "vitest";

import {
  VERDICT_TRIAGE,
  isFlagged,
  isInsufficientEvidence,
  triageForVerdict,
  type FindingTriage,
  type FindingVerdict,
  type Verdict,
} from "../src/index.js";

describe("unified verdict scale and 1-to-1 triage", () => {
  it("maps every canonical verdict 1-to-1 to its triage bucket", () => {
    const cases: Array<[Verdict, FindingTriage]> = [
      ["Supported", "ok"],
      ["Partly supported", "review"],
      ["Partly contradicted", "fix"],
      ["Contradicted", "fix"],
      ["Insufficient evidence", "review"],
      ["Not checked", "not_checked"],
    ];

    expect(Object.keys(VERDICT_TRIAGE)).toHaveLength(6);
    for (const [verdict, expected] of cases) {
      expect(VERDICT_TRIAGE[verdict]).toBe(expected);
      expect(triageForVerdict(verdict)).toBe(expected);
    }
  });

  it("triageForVerdict returns null for missing or non-canonical values", () => {
    expect(triageForVerdict(null)).toBeNull();
    expect(triageForVerdict(undefined)).toBeNull();
    expect(triageForVerdict("")).toBeNull();
    expect(triageForVerdict("True")).toBeNull();
    expect(triageForVerdict("Accurate")).toBeNull();
    expect(triageForVerdict("No Public Record")).toBeNull();
    expect(triageForVerdict("Unsupported")).toBeNull();
    expect(triageForVerdict("No evidence")).toBeNull();
    expect(triageForVerdict("toString")).toBeNull();
  });

  it("isFlagged reads finding.triage exclusively", () => {
    expect(isFlagged({ triage: "fix" })).toBe(true);
    expect(isFlagged({ triage: "review" })).toBe(true);
    expect(isFlagged({ triage: "ok" })).toBe(false);
    expect(isFlagged({ triage: "not_checked" })).toBe(false);
    expect(isFlagged({ triage: null })).toBe(false);
    expect(isFlagged({})).toBe(false);
    expect(isFlagged(null)).toBe(false);
    expect(isFlagged(undefined)).toBe(false);
    // Legacy `is_issue` is ignored in v5.0.0.
    expect(isFlagged({ is_issue: true } as unknown as { triage?: string | null })).toBe(false);
  });

  it("isInsufficientEvidence detects Insufficient evidence findings cleanly", () => {
    expect(isInsufficientEvidence({ verdict: "Insufficient evidence" })).toBe(true);
    expect(isInsufficientEvidence({ verdict: "Supported" })).toBe(false);
    expect(isInsufficientEvidence({ verdict: "No evidence" })).toBe(false);
    expect(isInsufficientEvidence({ verdict: "Unsupported" })).toBe(false);
    expect(isInsufficientEvidence({ verdict: "No Public Record" })).toBe(false);
    expect(isInsufficientEvidence({ verdict: null })).toBe(false);
    expect(isInsufficientEvidence(null)).toBe(false);
    expect(isInsufficientEvidence(undefined)).toBe(false);
  });

  it("aliases FindingVerdict to Verdict", () => {
    expectTypeOf<FindingVerdict>().toEqualTypeOf<Verdict>();
  });
});
