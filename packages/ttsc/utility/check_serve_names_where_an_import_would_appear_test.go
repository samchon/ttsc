package utility

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeNamesWhereAnImportWouldAppear verifies a resident host says
// where the compiler looks for an import its Program could not resolve, without
// a cycle.
//
// The watch starts the whole compiler beside the host otherwise, which loads
// the same Program a second time (samchon/ttsc#2895).
//
//  1. Ask before any Program exists: the host names nothing.
//  2. Load a project whose source imports a missing file: the place is named.
//  3. Require the questions to leave the counts of loads and updates alone.
//
// @evidence contracts/testing.md#behavioral-verification The real host state answers each request line over a temporary project.
// @evidence contracts/testing.md#independent-expectations TypeScript looks for `./absent` as `absent.ts` beside the importing source.
// @evidence contracts/testing.md#distinguishing-cases Check and build hosts, before and after a load.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over small temporary projects; no process starts.
func TestCheckServeNamesWhereAnImportWouldAppear(t *testing.T) {
  for _, command := range []string{"check-serve", "build-serve"} {
    root := t.TempDir()
    writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"module":"esnext","moduleResolution":"bundler","types":[],"rootDir":"src","outDir":"dist"},"include":["src"]}`)
    writeCheckServeFile(t, filepath.Join(root, "src", "main.ts"), "import \"./absent\";\n")
    base, ok := parseHostOptions(command, []string{"--cwd", root}, nil, nil)
    if !ok {
      t.Fatalf("%s options rejected", command)
    }
    base.noEmit = command == "check-serve"
    state := &checkServeState{command: command, base: base}
    if unknown := serveCheckLine(t, state, checkServeRequest{Lookups: true}); !unknown.AnswersLookups || unknown.Lookups != nil {
      t.Errorf("%s: no Program: %+v", command, unknown)
    }
    if loaded := serveCheckLine(t, state, checkServeRequest{}); !loaded.AnswersLookups || loaded.Lookups != nil {
      t.Errorf("%s: the first cycle: %+v", command, loaded)
    }
    loads, updates := state.loads, state.updates
    named := serveCheckLine(t, state, checkServeRequest{Lookups: true})
    if named.Lookups == nil || !strings.Contains(strings.Join(named.Lookups.Lines, "\n"), "/src/absent.ts' does not exist.") || len(named.Lookups.Files) != 0 {
      t.Errorf("%s: the places: %+v", command, named)
    }
    if state.loads != loads || state.updates != updates {
      t.Errorf("%s: the question moved the Program", command)
    }
    state.close()
  }
}
