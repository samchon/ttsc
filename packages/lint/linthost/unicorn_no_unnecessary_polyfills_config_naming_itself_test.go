package linthost

import "testing"

// TestUnicornNoUnnecessaryPolyfillsConfigNamingItself verifies that a
// Browserslist configuration that asks for itself leaves the rule silent
// (samchon/ttsc#2984).
//
// The query resolves the configuration that holds it. Without an end that fills
// the stack, which Go cannot recover from, so the whole host would die.
//
//  1. Name the configuration in each place a configuration can come from, alone
//     and joined with a query that resolves.
//  2. Name it in the option, where it means the project's own configuration.
//
// @evidence contracts/testing.md#behavioral-verification The rule runs over real configuration files; an endless resolution would end this test process instead of returning no finding.
// @evidence contracts/testing.md#independent-expectations Browserslist throws a RangeError there, which upstream's rule catches and answers with silence. Node 6 has Object.assign, so each configuration without the query reports.
// @evidence contracts/testing.md#distinguishing-cases A file, a manifest, a variable and the option; joined by a line, and, or and not; and the option over a configuration that ends.
// @evidence contracts/testing.md#execution-ownership In-process runs over temporary projects. The test stays sequential because it sets a variable.
func TestUnicornNoUnnecessaryPolyfillsConfigNamingItself(t *testing.T) {
  runAlone(t)
  const source = `require("object-assign")`
  t.Setenv("BROWSERSLIST", "")
  for _, config := range []string{
    "browserslist config",
    "node 6\nbrowserslist config",
    "node 6 and browserslist config",
    "node 6 or Browserslist Config",
    "node 6 and not browserslist config",
    "node 6\nnot browserslist config",
  } {
    files := map[string]string{".browserslistrc": config + "\n"}
    assertProjectClean(t, files, "index.ts", source, "")
    assertProjectClean(t, files, "index.ts", source, `{"targets":"browserslist config"}`)
    assertProjectClean(t, files, "index.ts", source, `{"targets":{"browsers":"browserslist config"}}`)
  }
  assertProjectClean(t, map[string]string{
    "package.json": `{"browserslist":["node 6","browserslist config"]}`,
  }, "index.ts", source, "")

  finite := map[string]string{".browserslistrc": "node 6\n"}
  for _, options := range []string{
    "",
    `{"targets":"browserslist config"}`,
    `{"targets":["node 6 and browserslist config"]}`,
    `{"targets":{"browsers":"browserslist config"}}`,
  } {
    assertProjectReports(t, finite, "index.ts", source, options, polyfillMessageBuiltIn)
  }

  // The variable stands before the file.
  t.Setenv("BROWSERSLIST", "node 6 or browserslist config")
  assertProjectClean(t, finite, "index.ts", source, "")
  t.Setenv("BROWSERSLIST", "node 6")
  assertProjectReports(t, nil, "index.ts", source, `{"targets":"browserslist config"}`, polyfillMessageBuiltIn)
}
