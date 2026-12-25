package compiler_test

import (
  "context"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationKeepsJSONVersions verifies that both signature
// completion paths keep JSON versions as upstream does (samchon/ttsc#3082).
//
//  1. Check a JSON reader alongside a TypeScript implementation.
//  2. Complete signatures by saving the snapshot or replacing both inputs.
//  3. Inspect the old records. Only the implementation needs a declaration.
//  4. Require the unchanged reader to reject a string and accept a repair.
//
// @evidence contracts/testing.md#behavioral-verification The unit inspects retained records across a real diagnostics transition and a build information write.
// @evidence contracts/testing.md#independent-expectations JSON and declaration files use their versions. The numeric reader cannot accept a string.
// @evidence contracts/testing.md#distinguishing-cases An implementation whose declaration omits its body must change signature in the same batch.
// @evidence contracts/testing.md#execution-ownership Both generations use an in-memory disk and in-process compiler.
func TestResidentCompilationKeepsJSONVersions(t *testing.T) {
  const data = "/project/src/data.json"
  for _, mode := range []string{"resident", "serialized"} {
    t.Run(mode, func(t *testing.T) {
      ctx := context.Background()
      project := newResidentProject(t, []string{"--noEmit"})
      project.configure(`"strict":true,"resolveJsonModule":true,"allowSyntheticDefaultImports":true`)
      project.disk.write(data, `{"value":1}`)
      project.disk.write("/project/src/reader.ts", "import data from './data.json'; export const read: number = data.value;\n")
      source := project.edit("src/value.ts", 0)
      if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
        t.Fatalf("initial compile: %+v", result)
      }
      var state ResidentDiagnostics
      if found := state.Diagnostics(ctx, project.program()); len(found) != 0 || !state.Settled() {
        t.Fatalf("initial diagnostics: %v", found)
      }
      module := HeldFileInfo(&state, data)
      library := HeldFileInfo(&state, "/project/src/library.d.ts")
      implementation := HeldFileInfo(&state, source)
      if module == nil || library == nil || implementation == nil ||
        module.Signature() != module.Version() || library.Signature() != library.Version() || implementation.Signature() != implementation.Version() {
        t.Fatal("expected three initial source versions")
      }
      if mode == "serialized" {
        const anchor = "/project/cache.tsbuildinfo"
        document, err := state.WriteBuildInfo(ctx, anchor)
        if err != nil || len(document) == 0 {
          t.Fatalf("build information: %d bytes, %v", len(document), err)
        }
        program := project.program()
        if !state.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, document) {
          t.Fatal("could not restore the serialized snapshot")
        }
      }
      project.disk.write(data, `{"value":"bad"}`)
      project.edit("src/value.ts", 1)
      if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{data, source}}); result.Declined {
        t.Fatal("declined edit")
      }
      if found := state.Diagnostics(ctx, project.program()); len(found) != 1 || found[0].Code() != 2322 {
        t.Errorf("reader diagnostics: %v", found)
      }
      if module.Signature() != module.Version() {
        t.Errorf("JSON signature differs from source version: %q vs %q", module.Signature(), module.Version())
      }
      if library.Signature() != library.Version() || implementation.Signature() == "" || implementation.Signature() == implementation.Version() {
        t.Error("expected only the implementation to acquire a declaration signature")
      }
      project.disk.write(data, `{"value":2}`)
      if result := project.host.Compile(ResidentChange{Complete: true, Paths: []string{data}}); result.Declined || result.Status != 0 {
        t.Fatalf("repair: %+v", result)
      }
      if found := state.Diagnostics(ctx, project.program()); len(found) != 0 {
        t.Errorf("reader after repair: %v", found)
      }
    })
  }
}
