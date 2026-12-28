package driver_test

import (
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestPathReferencesObserveContentMapperFiles verifies that a triple-slash path
// reference to a file only a content mapper can read is an input of its module
// before that file exists.
//
// The compiler accepts the extensions of the project's mappers there. The
// replay left them out, so creating the file did not invalidate the module.
//
//  1. Load a mapper project whose module refers to missing files, one of the
//     mapper's extension, one without an extension and one of a foreign one.
//  2. Require the first two as candidates of the module.
//  3. Require that the foreign file, which the compiler refuses, is none.
//
// @evidence contracts/testing.md#behavioral-verification Real LoadProgram and NewTransformGraph publish the candidates that a host watches.
// @evidence contracts/testing.md#independent-expectations The candidate names follow from the authored references and the extension in the authored config.
// @evidence contracts/testing.md#distinguishing-cases An extension the project maps and one it does not map share one module, so accepting every extension fails too.
// @evidence contracts/testing.md#execution-ownership The driver unit owns one temporary mapper project, native Program and in-process mapper, and closes the Program.
func TestPathReferencesObserveContentMapperFiles(t *testing.T) {
  root := contentmapper.WriteProject(t)
  writeProjectFile(t, root, "index.ts", "/// <reference path=\"./later.sql\" />\n/// <reference path=\"./bare\" />\n/// <reference path=\"./later.foreign\" />\nimport { query } from \"./query.sql\";\nexport const value: string = query.name;\n")
  program, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{
    TsgoArgs:           []string{"--runExternalCode"},
    StartContentMapper: contentmapper.ServeColumn().Start,
  })
  if err != nil || program == nil || len(diags) != 0 {
    t.Fatalf("mapper load: %v %#v", err, diags)
  }
  t.Cleanup(func() {
    if err := program.Close(); err != nil {
      t.Error(err)
    }
  })
  candidates := driver.NewTransformGraph(program, root).Candidates["index.ts"]
  for name, want := range map[string]bool{"later.sql": true, "bare.ts": true, "later.foreign": false} {
    if got := slices.Contains(candidates, name); got != want {
      t.Errorf("%s is a candidate of index.ts: %v, want %v: %v", name, got, want, candidates)
    }
  }
}
