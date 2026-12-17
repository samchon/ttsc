package driver

import (
  "strings"
  "testing"
)

// TestTransformGraphNarrowsIntrinsicGlobals verifies an intrinsic global does
// not pull in the imports of its file. A typeof global still does.
//
//  1. Load a global of type number that imports another file.
//  2. Require graph.globals to omit that import.
//  3. Load a global of type typeof that import and require the import to remain.
//
// @evidence contracts/testing.md#behavioral-verification Loads a Program and reads NewTransformGraph. The globals list is the graph the host publishes.
// @evidence contracts/testing.md#independent-expectations The declared type number names no import. typeof names the imported binding. The list is compared with those facts.
// @evidence contracts/testing.md#distinguishing-cases The intrinsic declaration and the typeof declaration are separate projects.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project. It starts no host.
func TestTransformGraphNarrowsIntrinsicGlobals(t *testing.T) {
  load := func(global string) *TransformGraph {
    t.Helper()
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler"},"include":["src"]}`)
    write("src/value.ts", "export const value = 1;\n")
    write("src/global.d.ts", global)
    write("src/main.ts", "export const main = 1;\n")
    prog, diags, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
    if err != nil || prog == nil || len(diags) != 0 {
      t.Fatalf("load: %v %v", err, diags)
    }
    t.Cleanup(func() { _ = prog.Close() })
    if problems := prog.Diagnostics(); len(problems) != 0 {
      t.Fatalf("diagnostics: %v", problems)
    }
    return NewTransformGraph(prog, root)
  }
  intrinsic := load("import { value } from \"./value\";\ndeclare global {\n  const answer: number;\n}\nexport {}\n")
  for _, global := range intrinsic.Globals {
    if strings.HasSuffix(global, "value.ts") {
      t.Fatalf("intrinsic global retained %s in %v", global, intrinsic.Globals)
    }
  }
  typed := load("import { value } from \"./value\";\ndeclare global {\n  const answer: typeof value;\n}\nexport {}\n")
  found := false
  for _, global := range typed.Globals {
    if strings.HasSuffix(global, "value.ts") {
      found = true
    }
  }
  if !found {
    t.Fatalf("typeof global dropped value.ts from %v", typed.Globals)
  }
}
