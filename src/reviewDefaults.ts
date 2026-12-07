import {
  normalizeCheck,
  normalizeCitecheck,
  normalizeReview,
  normalizeReviewListItem,
} from "./compat.js";

/**
 * The same for a `/check` body: `[]` for `findings`, `null` for `failure` when
 * absent on a settled check. Keys the server sent are never touched. Returns a copy.
 */
export function withCheckDefaults<T>(body: T, legacyAliases = true): T {
  if (!legacyAliases) return body;
  const normalized = normalizeCheck(body);
  if (!isObject(normalized)) return body;
  const b: Record<string, unknown> = { ...normalized };
  b["findings"] ??= [];
  if (Array.isArray(b["findings"])) {
    b["findings"] = normalizeFindingsDefaults(b["findings"] as unknown[]);
  }
  if (b["failure"] === undefined && b["status"] !== "queued") {
    b["failure"] = null;
  }
  fillRunMetaDefaults(b);
  return b as T;
}

function normalizeRunProgressDefaults(progress: Record<string, unknown>): Record<string, unknown> {
  const p = { ...progress };
  if (p["total"] === undefined) p["total"] = null;
  return p;
}

function normalizeTriageCountsDefaults(triage: Record<string, unknown>): Record<string, unknown> {
  const t = { ...triage };
  for (const k of ["fix", "review", "ok", "not_checked"]) {
    if (t[k] === undefined || t[k] === null) t[k] = 0;
  }
  return t;
}

function normalizeStatsDefaults(stats: Record<string, unknown>): Record<string, unknown> {
  const s = { ...stats };
  if (s["completed"] === undefined && s["checked"] !== undefined) s["completed"] = s["checked"];
  if (s["triage"] === undefined) {
    s["triage"] = null;
  } else if (isObject(s["triage"])) {
    s["triage"] = normalizeTriageCountsDefaults(s["triage"]);
  }
  if (s["sources"] === undefined) s["sources"] = null;
  if (s["domains"] === undefined) s["domains"] = null;
  return s;
}

function normalizeWarningsDefaults(warnings: unknown[]): unknown[] {
  return warnings.map((w) => {
    if (!isObject(w)) return w;
    const row = { ...w };
    if (row["verifier"] === undefined) row["verifier"] = null;
    return row;
  });
}

function fillRunMetaDefaults(b: Record<string, unknown>): void {
  if (b["result"] === undefined && b["outcome"] !== undefined) {
    b["result"] = b["outcome"];
  }
  if (isObject(b["progress"])) {
    b["progress"] = normalizeRunProgressDefaults(b["progress"]);
  }
  if (isObject(b["stats"])) {
    b["stats"] = normalizeStatsDefaults(b["stats"]);
  }
  if (b["warnings"] === null) {
    b["warnings"] = [];
  } else if (Array.isArray(b["warnings"])) {
    b["warnings"] = normalizeWarningsDefaults(b["warnings"] as unknown[]);
  }
}

function normalizeFindingsDefaults(findings: unknown[]): unknown[] {
  return findings.map((f) => {
    if (!isObject(f)) return f;
    let row: Record<string, unknown> = { ...f };
    for (const k of [
      "triage",
      "statement",
      "positions",
      "verdict",
      "confidence",
      "rationale",
      "suggestion",
      "fact",
      "citation",
      "failure",
    ]) {
      if (row[k] === undefined) row[k] = null;
    }
    if (isObject(row["suggestion"])) {
      const s = { ...row["suggestion"] };
      if (s["rewrite"] === undefined) s["rewrite"] = null;
      s["edits"] ??= [];
      row = { ...row, suggestion: s };
    }
    if (isObject(row["fact"])) {
      const fact = { ...row["fact"] };
      fact["sources"] ??= [];
      if (fact["url"] === undefined) fact["url"] = null;
      row = { ...row, fact };
    }
    if (isObject(row["citation"])) {
      const cit = { ...row["citation"] };
      for (const k of ["reason", "snippet", "missing_quote", "hint"]) {
        if (cit[k] === undefined) cit[k] = null;
      }
      if (isObject(cit["cited"])) {
        const cited = { ...cit["cited"] };
        for (const k of ["reference", "url", "doi"]) if (cited[k] === undefined) cited[k] = null;
        cited["quotes"] ??= [];
        cit["cited"] = cited;
      }
      if (isObject(cit["source"])) {
        const src = { ...cit["source"] };
        for (const k of ["url", "title", "published_date", "language", "version", "read"]) {
          if (src[k] === undefined) src[k] = null;
        }
        cit["source"] = src;
      }
      if (isObject(cit["registry"])) {
        const reg = { ...cit["registry"] };
        if (reg["registered"] === undefined) reg["registered"] = null;
        reg["differences"] ??= [];
        cit["registry"] = reg;
      }
      row = { ...row, citation: cit };
    }
    return row;
  });
}

/**
 * The same for a citation check's body: `[]` for the three lists, `null` for
 * `more_citations`. Keys the server sent are never touched. Returns a copy.
 */
export function withCitecheckDefaults<T>(body: T, legacyAliases = true): T {
  // A client made with `legacyAliases: false` returns the body as sent.
  if (!legacyAliases) return body;
  const normalized = normalizeCitecheck(body);
  if (!isObject(normalized)) return body;
  const b: Record<string, unknown> = { ...normalized };
  for (const key of ["citations", "citation_issues", "citation_failures"]) b[key] ??= [];
  if (b["more_citations"] === undefined) b["more_citations"] = null;
  if (b["result"] === undefined && b["outcome"] !== undefined) b["result"] = b["outcome"];
  return b as T;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function withNull(v: unknown, key: string): unknown {
  if (!isObject(v) || v[key] !== undefined) return v;
  return { ...v, [key]: null };
}

/**
 * Fills the citation keys a review body does not carry, so it reads like a
 * review that checks no citation: `[]` for the lists, `null` for the counts,
 * `more_claims`, `more_citations` and `policy.max_citations`, `0` for
 * `citation_issues`. The claim positions an older body lacks
 * (`more_claim_locations`, each claim row's `positions`) read as `null`, and
 * so do the suggested edits (each claim row's and issue's `suggested_edits`;
 * `policy.suggest_edits` reads as `false`) and the assessment's rewrite
 * (each claim row's `assessment.suggested_rewrite`); the assessment's pages
 * consulted (`assessment.searched_pages`) read as `[]`.
 * Keys the server sent are never touched. Returns a copy.
 */
export function withReviewDefaults<T>(body: T, legacyAliases = true): T {
  // A client made with `legacyAliases: false` returns the body as sent.
  if (!legacyAliases) return body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  // Both response shapes first, so a default never sits beside a value the
  // server sent under the other name.
  const b = { ...(normalizeReview(body) as Record<string, unknown>) };
  b["citation_issues"] ??= [];
  b["citation_failures"] ??= [];
  // Only the full view carries rows: `citations` sits beside `claims`.
  if (Array.isArray(b["claims"])) b["citations"] ??= [];
  for (const key of ["more_claims", "more_claim_locations", "more_citations"]) {
    if (b[key] === undefined) b[key] = null;
  }
  // A row key the body does not carry reads as null.
  if (Array.isArray(b["claims"])) {
    b["claims"] = (b["claims"] as unknown[]).map((c) => {
      const row = withNull(withNull(c, "positions"), "suggested_edits");
      if (!isObject(row) || !isObject(row["assessment"])) return row;
      const assessment = {
        ...(withNull(row["assessment"], "suggested_rewrite") as Record<string, unknown>),
      };
      assessment["searched_pages"] ??= [];
      return { ...row, assessment };
    });
  }
  if (Array.isArray(b["issues"])) {
    b["issues"] = (b["issues"] as unknown[]).map((i) => withNull(i, "suggested_edits"));
  }
  if (Array.isArray(b["citation_issues"])) {
    b["citation_issues"] = (b["citation_issues"] as unknown[]).map((i) =>
      withNull(i, "missing_quote"),
    );
  }
  if (Array.isArray(b["citations"])) {
    b["citations"] = (b["citations"] as unknown[]).map((row) => {
      if (!isObject(row) || !isObject(row["check"])) return row;
      return { ...row, check: withNull(row["check"], "missing_quote") };
    });
  }
  if (Array.isArray(b["findings"])) {
    b["findings"] = normalizeFindingsDefaults(b["findings"] as unknown[]);
  }
  fillRunMetaDefaults(b);
  fillSummaryPolicyDefaults(b);
  return b as T;
}

function fillSummaryPolicyDefaults(b: Record<string, unknown>): void {
  const summary = b["summary"];
  if (summary && typeof summary === "object" && !Array.isArray(summary)) {
    const s = { ...(summary as Record<string, unknown>) };
    for (const key of [
      "citations_found",
      "citations_selected",
      "citation_limit",
      "citation_limit_reached",
      "citation_checks",
      "citations_skipped",
    ]) {
      if (s[key] === undefined) s[key] = null;
    }
    s["citation_issues"] ??= 0;
    b["summary"] = s;
  }
  const policy = b["policy"];
  if (policy && typeof policy === "object" && !Array.isArray(policy)) {
    const p = { ...(policy as Record<string, unknown>) };
    if (p["max_citations"] === undefined) p["max_citations"] = null;
    if (p["suggest_edits"] === undefined) p["suggest_edits"] = false;
    b["policy"] = p;
  }
}

/**
 * Fills the defaults for one review list item: `summary` citation keys
 * (`citations_found`, `citations_selected`, `citation_limit`,
 * `citation_limit_reached`, `citation_checks`, `citations_skipped` -> null,
 * `citation_issues` -> 0) and `policy` (`max_citations` -> null,
 * `suggest_edits` -> false).
 * Does not add `citations`, `citation_issues`, `citation_failures`, or `more_*`
 * keys to the top-level item.
 */
export function withReviewListItemDefaults<T>(body: T, legacyAliases = true): T {
  // A client made with `legacyAliases: false` returns the body as sent.
  if (!legacyAliases) return body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const b = { ...(normalizeReviewListItem(body) as Record<string, unknown>) };
  if (b["result"] === undefined && b["outcome"] !== undefined) {
    b["result"] = b["outcome"];
  }
  if (isObject(b["stats"])) {
    b["stats"] = normalizeStatsDefaults(b["stats"]);
  }
  fillSummaryPolicyDefaults(b);
  return b as T;
}

/**
 * Normalizes a `GET /reviews` response: maps each item through
 * `withReviewListItemDefaults(item, legacyAliases)`.
 */
export function normalizeReviewList(body: unknown, legacyAliases = true): unknown {
  if (!isObject(body) || !Array.isArray(body["items"])) return body;
  return {
    ...body,
    items: (body["items"] as unknown[]).map((item) =>
      withReviewListItemDefaults(item, legacyAliases),
    ),
  };
}
