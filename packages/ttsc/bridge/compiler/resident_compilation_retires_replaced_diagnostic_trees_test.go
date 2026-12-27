package compiler_test

import (
  "runtime"
  "strings"
  "testing"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRetiresReplacedDiagnosticTrees verifies that the
// retirement collection can free a declaration named by a caller's error (#3510).
//
//  1. Check a call missing an argument. Keep both sources weakly.
//  2. Move the parameter without changing the signature and reload in memory.
//  3. Collect at retirement and check the surviving tree and the new location.
//  4. Repeat the request and require reuse of the corrected report.
//
// @evidence contracts/testing.md#behavioral-verification The host reloads the project and the collector tests reachability inside Retired, before the next diagnostic query.
// @evidence contracts/testing.md#independent-expectations The callee changed and the caller did not. A fresh upstream command checks the entire formatted diagnostic, including the new parameter line.
// @evidence contracts/testing.md#distinguishing-cases An unchanged caller can keep a diagnostic pointing at the replaced callee. TestResidentCompilationAnnouncesRetirement covers replacements without diagnostic links.
// @evidence contracts/testing.md#execution-ownership This Go unit uses an in-memory disk and the compiler in the test process.
func TestResidentCompilationRetiresReplacedDiagnosticTrees(t *testing.T) {
  const caller = "/project/src/call.ts"
  const callee = "/project/src/callee.ts"
  const declaration = "export function callee(size: number): void {}\n"
  project := newResidentProject(t, []string{"--pretty", "--noEmit"})
  // An incremental command would restore from disk on invalidation.
  project.configure(`"strict":true,"declaration":false`)
  project.disk.write(caller, "import { callee } from './callee';\ncallee();\n")
  project.disk.write(callee, declaration)
  var call, target weak.Pointer[ast.SourceFile]
  retired := 0
  project.options.Retired = func() {
    retired++
    runtime.GC()
    if target.Value() != nil {
      t.Error("the copied diagnostic kept the replaced callee alive at retirement")
    }
    if call.Value() == nil {
      t.Error("the unchanged caller was discarded at retirement")
    }
  }
  project.host = NewResidentCompilation(project.options)
  first := project.compile("missing argument", ResidentChange{})
  if !strings.Contains(first.Output, "TS2554") || !strings.Contains(first.Output, "callee.ts") {
    t.Fatalf("missing related parameter location: %q", first.Output)
  }
  source := func(path string) weak.Pointer[ast.SourceFile] {
    file := project.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(path))
    if file == nil {
      t.Fatalf("missing source %s", path)
    }
    return weak.Make(file)
  }
  call, target = source(caller), source(callee)
  project.disk.write(callee, "// Moved.\n\n"+declaration)
  moved := project.compile("moved parameter", ResidentChange{Invalidate: true})
  if retired != 1 || !moved.Loaded || moved.Output == first.Output {
    t.Fatalf("retired %d times after moving the parameter: %+v", retired, moved)
  }
  if again := project.compile("unchanged", ResidentChange{Complete: true}); again.Checked != 0 || again.Output != moved.Output {
    t.Errorf("failed to reuse the corrected report: %+v", again)
  }
}
