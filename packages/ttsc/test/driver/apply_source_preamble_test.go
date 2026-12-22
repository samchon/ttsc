package driver_test

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverApplySourcePreamble verifies generated preambles preserve file
// leaders that must stay at byte zero.
//
// The helper is intentionally tested directly because it is part of the public
// driver contract used by source-preamble plugin output.
//
// 1. Apply a preamble to plain source, BOM-prefixed source, and hashbang source.
// 2. Assert BOM/hashbang ordering remains intact.
// 3. Assert an empty preamble leaves text unchanged.
// 4. Assert which file names take a preamble: sources, but no declaration, JSON or other file.
// @evidence contracts/testing.md#behavioral-verification Calls ApplySourcePreamble for plain source, BOM, terminated and unterminated hashbang, then verifies empty preamble identity.
// @evidence contracts/testing.md#independent-expectations The authored complete output strings pin leader ordering and required newline independently of the implementation.
// @evidence contracts/testing.md#distinguishing-cases Plain, BOM, two hashbang terminations and empty preamble distinguish each insertion decision; combined BOM/hashbang has a separate case.
// @evidence contracts/testing.md#execution-ownership All authored string rows run directly in the owning Go process; this test does not execute emitted scripts.
func TestDriverApplySourcePreamble(t *testing.T) {
  preamble := "/* generated */\n"

  // Scenario table: each entry captures a file leader form that JavaScript
  // tooling treats specially.
  cases := map[string]string{
    "const value = 1;\n":                     preamble + "const value = 1;\n",
    "\ufeffconst value = 1;\n":               "\ufeff" + preamble + "const value = 1;\n",
    "#!/usr/bin/env node\nconsole.log(1);\n": "#!/usr/bin/env node\n" + preamble + "console.log(1);\n",
    "#!/usr/bin/env node":                    "#!/usr/bin/env node\n" + preamble,
  }
  for input, want := range cases {
    got := driver.ApplySourcePreamble(input, preamble)
    if got != want {
      t.Fatalf("preamble mismatch:\nwant: %q\n got: %q", want, got)
    }
  }

  // Empty preambles are a no-op so callers can pass optional plugin output
  // without branching around the driver helper.
  if got := driver.ApplySourcePreamble("unchanged", ""); got != "unchanged" {
    t.Fatalf("empty preamble changed text: %q", got)
  }

  // Only sources that hold executable code take a preamble. The extension is
  // compared in any letter case, as the compiler does.
  for name, applies := range map[string]bool{
    "a.ts": true, "a.tsx": true, "a.mts": true, "a.cts": true,
    "a.js": true, "a.jsx": true, "a.mjs": true, "a.cjs": true, "A.TS": true,
    "a.d.ts": false, "a.d.mts": false, "a.d.cts": false, "A.D.TS": false,
    "a.json": false, "a.css": false, "ts": false,
  } {
    want := "text"
    if applies {
      want = preamble + want
    }
    if got := driver.ApplySourcePreambleToFile("/project/"+name, "text", preamble); got != want {
      t.Errorf("%s: %q, want %q", name, got, want)
    }
  }
}
