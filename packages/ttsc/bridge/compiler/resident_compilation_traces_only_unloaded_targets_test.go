package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationTracesOnlyUnloadedTargets verifies that a watch
// prepares no trace tasks for imports with loaded targets (#3233).
//
//  1. Load the same source population with zero or 256 resolved imports.
//  2. Check both public task queries and compare warmed trace allocations.
//  3. Add one missing import beside the loaded targets and trace only that one.
//
// @evidence contracts/testing.md#behavioral-verification UnresolvedLookupsOf enumerates real resident resolutions. Both public task queries must still report the loaded targets.
// @evidence contracts/testing.md#independent-expectations Every authored import names one distinct source. With no missing imports both traces are empty and require the same storage.
// @evidence contracts/testing.md#distinguishing-cases Building all tasks before filtering increases allocations. Omitting all tasks loses the missing import. A separate trace test covers resolved but unloaded files.
// @evidence contracts/testing.md#execution-ownership This Go unit warms each in-memory Program and measures only its lookup query. No process, filesystem or timer is required.
func TestResidentCompilationTracesOnlyUnloadedTargets(t *testing.T) {
  const count = 256
  const entry = "/project/src/main.ts"
  measure := func(imports int) float64 {
    p := newResidentProject(t, []string{"--noEmit"})
    p.configure(`"strict":true`)
    var source strings.Builder
    for index := range count {
      name := fmt.Sprintf("item%d", index)
      p.disk.write("/project/src/"+name+".ts", "export {};\n")
      if index < imports {
        fmt.Fprintf(&source, "import './%s';\n", name)
      }
    }
    p.disk.write(entry, source.String()+"export {};\n")
    if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
      t.Fatalf("initial compile: %+v", result)
    }
    program := p.program()
    selected := map[*ast.SourceFile]struct{}{program.GetSourceFileByPath(entry): {}}
    if all, own := ProgramResolutionTasks(program), SourceResolutionTasks(program, selected); len(all) != imports || len(own) != imports {
      t.Fatalf("got %d total and %d selected tasks for %d imports", len(all), len(own), imports)
    }
    allocations := testing.AllocsPerRun(10, func() {
      found := UnresolvedLookupsOf(program, p.disk)
      if len(found.Lines)+len(found.Files) != 0 {
        t.Fatal("traced a loaded target")
      }
    })
    if imports != 0 {
      p.disk.write(entry, source.String()+"import { x } from './missing'; export { x };\n")
      p.host.Compile(ResidentChange{Invalidate: true})
      found := UnresolvedLookupsOf(p.program(), p.disk)
      trace := strings.Join(found.Lines, "\n")
      if !strings.Contains(trace, "'./missing'") || strings.Contains(trace, "'./item") {
        t.Errorf("expected only the missing import in %q", trace)
      }
    }
    return allocations
  }
  if empty, loaded := measure(0), measure(count); loaded > empty {
    t.Errorf("loaded imports raised trace allocations from %g to %g", empty, loaded)
  }
}
