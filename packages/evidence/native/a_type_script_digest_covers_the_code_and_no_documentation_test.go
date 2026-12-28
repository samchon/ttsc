package evidence

import "testing"

/**
 * Verifies the digest of a TypeScript declaration covers its code and none of
 * its documentation.
 *
 * A review names this digest. If documentation counted, writing the review
 * would expire it. If code did not count, no edit would.
 *
 * 1. Scan modules whose declarations carry blocks above, inside and in a row.
 * 2. Compare each digest with the digest of the text that remains.
 *
 * @evidence contracts/testing.md#behavioral-verification scanTypeScriptInventory digests each unit of a parsed module.
 * @evidence contracts/testing.md#independent-expectations Every row states the text a digest covers as a literal, so neither a kept block nor a lost statement can pass.
 * @evidence contracts/testing.md#distinguishing-cases No block, one block, two blocks in a row, a block of a member and a line comment, which counts inside a body and not above it. The last row holds a comment that an arrow function reports and its statement does not, so the ranges of the two overlap.
 * @evidence contracts/testing.md#execution-ownership TestATypeScriptDigestCoversTheCodeAndNoDocumentation is a Go unit entry that parses strings in process and reads no file.
 */
func TestATypeScriptDigestCoversTheCodeAndNoDocumentation(t *testing.T) {
  for _, c := range []struct {
    name   string
    source string
    target string
    text   string
  }{
    {
      "bare", "export function bare(x: number): number {\n  // Kept.\n  return x + 1;\n}\n",
      "bare", "export function bare(x: number): number {\n  // Kept.\n  return x + 1;\n}",
    },
    {
      "line comment", "const a = 1;\n\n// Dropped.\nexport function bare(): void {}\n",
      "bare", "export function bare(): void {}",
    },
    {
      "one block", "const a = 1;\n/** Outer. */\nexport function documented(): void {}\n",
      "documented", "export function documented(): void {}",
    },
    {
      "two blocks", "/** First. */\n/** Second. */\nexport function documented(): void {}\n",
      "documented", "export function documented(): void {}",
    },
    {
      "member", "/** Class. */\nexport class Service {\n  /** Member. */\n  run(): string {\n    return 'ok';\n  }\n}\n",
      "Service", "export class Service {\n  run(): string {\n    return 'ok';\n  }\n}",
    },
    {
      "overlap", "export function both(): void { a(); /** Trailing. */\n /** Leading. */ b => b; }\n",
      "both", "export function both(): void { a(); b => b; }",
    },
  } {
    found := false
    for _, unit := range parseTypeScriptInventory(t, "src/sample.ts", c.source).Units {
      if unit.Target != c.target {
        continue
      }
      found = true
      if want := contentDigest(c.text + "\x00"); unit.Digest != want {
        t.Errorf("%s: the digest of '%s' does not cover exactly %q", c.name, c.target, c.text)
      }
    }
    if !found {
      t.Errorf("%s: '%s' is no unit", c.name, c.target)
    }
  }
}
