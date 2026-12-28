package driver

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestDiagnosticsKeepPlacesThatHoldNoPreamble verifies a finding in a file
// without the preamble whose second location lies in a file with it.
//
// A declaration file never receives the preamble, so its own position is right
// as it stands. The declaration it conflicts with can be a source, whose
// position has to move all the same.
//
//  1. Load a source and a declaration file that give one property two types.
//  2. Require the finding at its place in the declaration file and its second
//     location at the authored place in the source.
//  3. Correct an absent finding, one without a file and an absent mapper.
//  4. Locate the preamble in a text that is a hashbang without an end, and in one
//     that does not hold it.
//
// @evidence contracts/testing.md#behavioral-verification A real Program's diagnostics pass the production correction, and its helpers answer directly for what no Program reports.
// @evidence contracts/testing.md#independent-expectations Offsets are found in the authored texts, which never held the preamble.
// @evidence contracts/testing.md#distinguishing-cases The first location holds no preamble and the second does. A hashbang without an end differs from one with it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestDiagnosticsKeepPlacesThatHoldNoPreamble(t *testing.T) {
  t.Parallel()
  const (
    preamble = "// first\n// second\n"
    source   = "interface Shared {\n  value: string;\n}\n"
    declared = "\ninterface Shared {\n  value: number;\n}\n"
  )
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/source.ts","src/declared.d.ts"]}`)
  write("src/source.ts", source)
  write("src/declared.d.ts", declared)
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}, SourcePreamble: preamble})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()

  found := program.Diagnostics()
  if len(found) != 1 || found[0].Code != 2717 || found[0].raw == nil {
    t.Fatalf("the project reports %v, want one TS2717", found)
  }
  if raw := found[0].raw; raw.File().Text() != declared || raw.Pos() != strings.Index(declared, "value") {
    t.Errorf("the finding moved to %d", raw.Pos())
  }
  if related := found[0].raw.RelatedInformation(); len(related) != 1 || related[0].File().Text() != source || related[0].Pos() != strings.Index(source, "value") {
    t.Errorf("the second location is %v, want the authored one", related)
  }

  if got := program.convertProgramDiagnostics([]*shimast.Diagnostic{nil, found[0].raw}); len(got) != 1 {
    t.Errorf("an absent finding was reported: %v", got)
  }
  mapper := program.newPreambleMapper()
  if mapper.viewOf(nil) != nil {
    t.Error("no file has an authored view")
  }
  if moved, ok := mapper.remapDiagnostic(nil); ok || moved != nil {
    t.Errorf("an absent finding moved to %v", moved)
  }
  var none *preambleMapper
  if kept, ok := none.remapDiagnostic(found[0].raw); !ok || kept != found[0].raw {
    t.Error("without a preamble a finding must stay as it is")
  }

  for text, want := range map[string]bool{
    "#!/usr/bin/env node":                    false,
    "#!/usr/bin/env node\n" + preamble:       true,
    "#!/usr/bin/env node\nexport {};\n":      false,
    preamble + "export {};\n":                true,
    "export {};\n" + preamble + "export {};": false,
  } {
    if _, length, ok := sourcePreambleRegion("/project/src/index.ts", text, preamble); ok != want || ok && length != len(preamble) {
      t.Errorf("%q holds a preamble: %v, want %v", text, ok, want)
    }
  }
}
