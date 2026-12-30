/**
 * Multi-language output — Spanish check.
 *
 *   export LENZ_API_KEY=lenz_...
 *   npx tsx examples/core/verify-spanish.ts
 *
 * Pass `language: "es"` — or any of the 39 supported ISO 639-1 language codes
 * (for example `en`, `es`, `de`, `fr`, `it`, `pt`, `nl`, `pl`, `ru`, `ko`,
 * `hi`, `ar`), or `"auto"` — and free-form prose (`rationale`,
 * `suggestion.rewrite`) comes back in that language. Verdict enums (`Supported`,
 * `Partly supported`, `Partly contradicted`, `Contradicted`, `Insufficient evidence`,
 * `Not checked`) stay in English so callers can branch deterministically.
 */

import { Lenz } from "lenz-io";

async function main(): Promise<void> {
  const client = new Lenz();

  const checked = await client.checkAndWait({
    statement: "La Tierra es plana",
    language: "es",
    suggestEdits: true,
  });

  const finding = checked.findings[0];
  console.log(`verdict: ${finding?.verdict}`); // 'Contradicted' (English enum)
  console.log(`language: ${checked.language}`); // 'es'
  console.log(`statement: ${finding?.statement}`);
  console.log(`rationale: ${finding?.rationale}`); // Spanish prose
}

void main();
