package compiler_test

import (
  "context"
  "slices"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReleasesOutputMarks verifies that extra write
// comparisons serve only the emit that requested them (#3268).
//
//  1. Export a constant through a barrel to an enum and an ordinary reader.
//  2. Change the constant twice. Only the enum embeds its value.
//  3. Inspect the compiler and a separate diagnostic client before and
//     after rest. Repeat with source output disabled.
//
// @evidence contracts/testing.md#behavioral-verification The resident command writes to the fixture disk. Both clients settle actual edits before their private references are inspected.
// @evidence contracts/testing.md#independent-expectations A fresh tsc invocation supplies the expected bytes. The enum depends on the constant value while the reader keeps a runtime reference.
// @evidence contracts/testing.md#distinguishing-cases The second edit needs both an extra write and a suppressed write. A diagnostic query and a noEmit build have no source writes to compare.
// @evidence contracts/testing.md#execution-ownership The Go unit owns the commands, clients and in-memory files. No process starts.
func TestResidentCompilationReleasesOutputMarks(t *testing.T) {
  for _, noEmit := range []bool{false, true} {
    var args []string
    if noEmit {
      args = []string{"--noEmit"}
    }
    project := newResidentProject(t, args)
    project.configure(`"strict":true,"declaration":false`)
    const source = "/project/src/source.ts"
    project.disk.write("/project/src/barrel.ts", "export * from \"./source\";\n")
    project.disk.write("/project/src/size.ts", "import { limit } from \"./barrel\";\nexport enum Size { Max = limit }\n")
    project.disk.write("/project/src/idle.ts", "import { limit } from \"./barrel\";\nexport const same: number = limit;\n")
    var client ResidentDiagnostics
    for _, value := range []string{"10", "20", "30"} {
      project.disk.write(source, "export const limit = "+value+";\n")
      project.compile(value, ResidentChange{Complete: true, Paths: []string{source}})
      if diagnostics := client.Diagnostics(context.Background(), project.program()); len(diagnostics) != 0 {
        t.Fatalf("unexpected diagnostics: %v", diagnostics)
      }
    }
    written := func(name string) bool {
      return slices.Contains(project.disk.asked, "write /project/dist/"+name+".js")
    }
    if written("size") == noEmit || written("idle") {
      t.Errorf("noEmit=%v writes: %v", noEmit, project.disk.asked)
    }
    check := func(stage string) {
      t.Helper()
      if command, query := HoldsWriteComparisons(project.host, &client); command || query {
        t.Errorf("retained script write comparisons %s: noEmit=%v command=%v query=%v", stage, noEmit, command, query)
      }
    }
    check("after reply")
    project.host.Rest()
    check("after rest")
  }
}
