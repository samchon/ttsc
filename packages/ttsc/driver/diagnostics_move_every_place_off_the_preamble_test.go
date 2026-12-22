package driver

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestDiagnosticsMoveEveryPlaceOffThePreamble verifies a finding's second
// location and the files findings name, under a source preamble.
//
// A type error also points at the declaration it refers to. That place lies in
// another file with a preamble of its own, or inside the preamble, where the
// user has no text. Findings of one file must also name one file object, by
// which the summary counts files.
//
//  1. Load two files under a preamble that declares a type.
//  2. Break the second file three times: twice against the first file's type and
//     once against the preamble's.
//  3. Require the authored line of each error, the authored place of the first
//     two declarations, no place for the third, and one object per file.
//
// @evidence contracts/testing.md#behavioral-verification A real Program's whole-program diagnostics pass the production preamble correction and are read as a renderer reads them.
// @evidence contracts/testing.md#independent-expectations Offsets are found in the authored texts, which never held the preamble.
// @evidence contracts/testing.md#distinguishing-cases A declaration in another source, one inside the preamble, and two findings of one file.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestDiagnosticsMoveEveryPlaceOffThePreamble(t *testing.T) {
  t.Parallel()
  const (
    preamble = "interface Injected {\n  lost: string;\n}\n"
    own      = "export interface Own {\n  kept: string;\n}\n"
    use      = "import type { Own } from \"./own\";\nexport const first: Own = {};\nexport const second: Own = {};\nexport const third: Injected = {};\n"
  )
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/own.ts", own)
  write("src/use.ts", use)
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}, SourcePreamble: preamble})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()

  found := program.Diagnostics()
  if len(found) != 3 {
    t.Fatalf("the project has %d findings, want 3: %v", len(found), found)
  }
  var used, declared *shimast.SourceFile
  for index, name := range []string{"first", "second", "third"} {
    finding := found[index]
    if finding.Code != 2741 || finding.Line != index+2 || finding.raw == nil || finding.raw.Pos() != strings.Index(use, name) || finding.raw.File().Text() != use {
      t.Errorf("%s is reported as %+v", name, finding)
      continue
    }
    if used == nil {
      used = finding.raw.File()
    }
    if finding.raw.File() != used {
      t.Errorf("%s names a second copy of its file", name)
    }
    related := finding.raw.RelatedInformation()
    if name == "third" {
      if len(related) != 0 {
        t.Errorf("%s points into the preamble: %v", name, related)
      }
      continue
    }
    if len(related) != 1 || related[0].File().Text() != own || related[0].Pos() != strings.Index(own, "kept") {
      t.Errorf("%s points at %v, want the authored declaration", name, related)
      continue
    }
    if declared == nil {
      declared = related[0].File()
    }
    if related[0].File() != declared {
      t.Errorf("%s names a second copy of the declaring file", name)
    }
  }
}
