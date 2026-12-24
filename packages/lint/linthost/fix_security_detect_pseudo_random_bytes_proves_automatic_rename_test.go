package linthost

import (
  "strings"
  "testing"
)

// TestFixSecurityDetectPseudoRandomBytesProvesAutomaticRename verifies
// `security/detect-pseudoRandomBytes` imposes the rename only for a proven
// Node crypto binding, leaves it as an opt-in suggestion where the module is
// likely, and says nothing about an application object of the same name.
//
// The member name has one Node successor, but a source-level object named
// `crypto` can be an application object. The declaration that the reference
// reads tells an import or require of `crypto` / `node:crypto` from a parameter
// or local of the same name.
//
//  1. Fix ESM and CommonJS Node crypto bindings, including a value-position
//     read, by rewriting the member name alone.
//  2. Leave the unbound corpus shape, and a required `crypto` that a later write
//     replaces, unchanged automatically while offering the explicit suggestion.
//  3. Assert each suggestion-only message names `crypto.randomBytes`.
//  4. Keep `crypto.randomBytes`, the same member on another object, a local
//     `crypto` object and a parameter of that name silent.
//
// @evidence contracts/testing.md#behavioral-verification The crypto rule automatically renames only proven Node bindings and exposes exact opt-in rewrites for an unbound or replaced crypto.
// @evidence contracts/testing.md#independent-expectations Literal ESM/CommonJS automatic results and two full authored suggestion results preserve unrelated source; titles and message suffix name randomBytes independently.
// @evidence contracts/testing.md#distinguishing-cases Node import/require bindings fix; an unbound object and a replaced require are suggestion-only; canonical API, another object, an application object and a parameter shadow remain silent.
// @evidence contracts/testing.md#execution-ownership TestFixSecurityDetectPseudoRandomBytesProvesAutomaticRename owns all snapshot and applyFindingFixesToText calls, retaining row-specific source failure identities.
func TestFixSecurityDetectPseudoRandomBytesProvesAutomaticRename(t *testing.T) {
  assertFixSnapshot(
    t,
    "security/detect-pseudoRandomBytes",
    "import * as crypto from \"node:crypto\";\nconst bytes = crypto.pseudoRandomBytes(16);\nconsole.log(bytes);\n",
    "import * as crypto from \"node:crypto\";\nconst bytes = crypto.randomBytes(16);\nconsole.log(bytes);\n",
  )
  assertFixSnapshot(
    t,
    "security/detect-pseudoRandomBytes",
    "const crypto = require(\"crypto\");\nconst generate = crypto.pseudoRandomBytes;\nconsole.log(generate);\n",
    "const crypto = require(\"crypto\");\nconst generate = crypto.randomBytes;\nconsole.log(generate);\n",
  )

  for index, source := range []string{
    "const bytes = crypto.pseudoRandomBytes(16);\nconsole.log(bytes);\n",
    "let crypto = require(\"crypto\");\ncrypto = other;\ncrypto.pseudoRandomBytes(16);\n",
  } {
    _, _, findings := runRuleFindingsSnapshot(t, "security/detect-pseudoRandomBytes", source, nil)
    if len(findings) != 1 {
      t.Fatalf("findings = %d, want 1 (%+v)", len(findings), findings)
    }
    finding := findings[0]
    if len(finding.Fix) != 0 || len(finding.Suggestions) != 1 {
      t.Fatalf("fix=%+v suggestions=%+v, want suggestion only", finding.Fix, finding.Suggestions)
    }
    if finding.Suggestions[0].Title != "Replace with `crypto.randomBytes`." {
      t.Fatalf("suggestion title = %q", finding.Suggestions[0].Title)
    }
    automatic, applied := applyFindingFixesToText(source, findings)
    if applied != 0 || automatic != source {
      t.Fatalf("automatic edits changed source: applied=%d source=%q", applied, automatic)
    }
    suggested, applied := applyFindingFixesToText(
      source,
      []*Finding{{Fix: finding.Suggestions[0].Edits}},
    )
    if applied != 1 || !strings.Contains(suggested, "crypto.randomBytes") {
      t.Fatalf("suggested edit: applied=%d source=%q", applied, suggested)
    }
    exactSuggestion := []string{
      "const bytes = crypto.randomBytes(16);\nconsole.log(bytes);\n",
      "let crypto = require(\"crypto\");\ncrypto = other;\ncrypto.randomBytes(16);\n",
    }[index]
    if suggested != exactSuggestion {
      t.Fatalf("suggestion changed unrelated source:\nwant %q\ngot %q", exactSuggestion, suggested)
    }
    if !strings.HasSuffix(finding.Message, "Use `crypto.randomBytes` instead.") {
      t.Fatalf("message = %q", finding.Message)
    }
  }

  for _, source := range []string{
    "const bytes = crypto.randomBytes(16);\nconsole.log(bytes);\n",
    "const bytes = weakRandom.pseudoRandomBytes(16);\nconsole.log(bytes);\n",
    "const crypto = { pseudoRandomBytes: (size: number) => size };\ncrypto.pseudoRandomBytes(16);\n",
    "import * as crypto from \"node:crypto\";\nfunction generate(crypto: { pseudoRandomBytes(size: number): number }) {\n  return crypto.pseudoRandomBytes(16);\n}\nconsole.log(generate);\n",
  } {
    assertRuleSkipsSource(t, "security/detect-pseudoRandomBytes", source)
  }
}
