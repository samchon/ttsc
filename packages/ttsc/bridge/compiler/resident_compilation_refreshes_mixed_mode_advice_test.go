package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRefreshesMixedModeAdvice verifies that a typed import
// cannot certify the untyped require of the same package on restore (#3484).
//
//  1. Read both exports of an anonymous package and save the TS7016 report.
//  2. Give the package a name and version without changing either target.
//  3. Restore the old report and compare its advice with a fresh check.
//
// @evidence contracts/testing.md#behavioral-verification A private build-info round trip crosses a manifest change in a Node16 project with two resolution modes.
// @evidence contracts/testing.md#independent-expectations A fresh compiler checks the same disk. The require alone lacks a declaration. The new package identity supplies advice that the anonymous package lacked.
// @evidence contracts/testing.md#distinguishing-cases A lookup by name alone lets the import hide the missing declaration. The check count distinguishes a targeted refresh from discarding all saved diagnostics.
// @evidence contracts/testing.md#execution-ownership The project, compiler and saved bytes stay in this Go unit.
func TestResidentCompilationRefreshesMixedModeAdvice(t *testing.T) {
  const folder = "/project/node_modules/pkg/"
  const exports = `"exports":{"import":"./typed.d.ts","require":"./untyped.js"}`
  const anchor = "/project/state.tsbuildinfo"
  project := newResidentProject(t, []string{"--module", "node16", "--moduleResolution", "node16"})
  project.configure(`"noEmit":true,"declaration":false,"allowJs":false,"noImplicitAny":true`)
  // The noLib fixture needs the global type for the resolution-mode attribute.
  project.disk.write("/project/src/library.d.ts", residentLibrary+"interface ImportAttributes { [key: string]: string; }\n")
  project.edit("src/other.ts", 0)
  project.disk.write(folder+"package.json", "{"+exports+"}")
  project.disk.write(folder+"typed.d.ts", "export type X = number;\n")
  project.disk.write(folder+"untyped.js", "module.exports = 1;\n")
  project.disk.write("/project/src/a.ts", `import type { X } from "pkg" with { "resolution-mode": "import" };
import value = require("pkg");
export const read: X = value;
`)
  first := project.compile("anonymous", ResidentChange{})
  var state ResidentDiagnostics
  initial := state.Diagnostics(t.Context(), project.program())
  if len(initial) != 1 || initial[0].Code() != 7016 || len(initial[0].MessageChain()) != 0 {
    t.Fatalf("expected TS7016 without advice: %q", first.Output)
  }
  data, err := state.WriteBuildInfo(t.Context(), anchor)
  if err != nil || len(data) == 0 {
    t.Fatalf("snapshot: %d bytes, error %v", len(data), err)
  }
  project.disk.write(folder+"package.json", `{"name":"pkg","version":"1.0.0",`+exports+"}")
  named := project.compile("named", ResidentChange{Invalidate: true})
  program := project.program()
  var fresh, restored ResidentDiagnostics
  expected := fresh.Diagnostics(t.Context(), program)
  if len(expected) != 1 || expected[0].Code() != 7016 || len(expected[0].MessageChain()) != 1 {
    t.Fatalf("expected TS7016 with advice: %q", named.Output)
  }
  advice := expected[0].MessageChain()[0].String()
  if named.Output == first.Output || !strings.Contains(named.Output, advice) {
    t.Fatalf("fresh advice %q missing from %q", advice, named.Output)
  }
  if !restored.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, data) {
    t.Fatal("declined snapshot")
  }
  found := restored.Diagnostics(t.Context(), program)
  if len(found) != 1 || found[0].Code() != 7016 || len(found[0].MessageChain()) != 1 || found[0].MessageChain()[0].String() != advice {
    t.Errorf("reused stale advice across resolution modes: %v", found)
  }
  if paths := restored.CheckedPaths(); len(paths) != 1 || paths[0] != "/project/src/a.ts" {
    t.Errorf("checked %v, want only the importer", paths)
  }
}
