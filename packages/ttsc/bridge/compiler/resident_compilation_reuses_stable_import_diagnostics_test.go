package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReusesStableImportDiagnostics verifies that only
// diagnostics which can change with resolution require another check (#3408).
//
//  1. Reload relative JavaScript imports and package side effects twice.
//  2. Add a value import from that same package and supply its identity.
//  3. Create and remove a neighbor of an extensionless ECMAScript import.
//
// @evidence contracts/testing.md#behavioral-verification ResidentCompilation loads new graphs over unchanged sources. Checked counts the files scheduled by the semantic query.
// @evidence contracts/testing.md#independent-expectations An upstream command checks each result on a copy of the disk. Only the non-relative value import can gain package advice. A neighboring file can change the extension suggested for an unresolved name.
// @evidence contracts/testing.md#distinguishing-cases Relative errors coexist with side effects in one file. Adding a value use of the same package defeats classification by its first import. TestResidentCompilationRefreshesJavaScriptAdvice covers hidden declarations.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the resident and fresh compilers in process on private memory files.
func TestResidentCompilationReusesStableImportDiagnostics(t *testing.T) {
  const options = `"noEmit":true,"declaration":false,"allowJs":false,"noImplicitAny":true`
  const folder = "/project/node_modules/pkg/"
  const value = "export const x = 1;\n"
  const relative = "import { x } from './legacy.js'; export { x };\n"
  project := newResidentProject(t, nil)
  project.configure(options)
  project.disk.write(folder+"index.js", value)
  project.disk.write(folder+"package.json", `{"exports":"./index.js"}`)
  project.disk.write("/project/src/legacy.js", value)
  project.disk.write("/project/src/relative.ts", relative)
  project.disk.write("/project/src/side.ts", "import 'pkg'; import './legacy.js'; export {};\n")
  project.disk.write("/project/src/both.ts", "import 'pkg'; "+relative)
  initial := project.compile("stable", ResidentChange{})
  if strings.Count(initial.Output, "TS7016") != 2 {
    t.Fatalf("expected two relative errors: %q", initial.Output)
  }
  reload := ResidentChange{Invalidate: true}
  for range 2 {
    result := project.compile("reload", reload)
    if !result.Loaded || result.Output != initial.Output {
      t.Fatalf("loaded=%v, output=%q", result.Loaded, result.Output)
    }
    if result.Checked != 0 {
      t.Errorf("stable imports triggered semantic checks for %d files", result.Checked)
    }
  }
  project.disk.write("/project/src/mixed.ts", "import 'pkg'; import { x } from 'pkg'; export { x };\n")
  anonymous := project.compile("value import", reload)
  project.disk.write(folder+"package.json", `{"exports":"./index.js","name":"pkg","version":"1.0.0"}`)
  named := project.compile("package advice", reload)
  if named.Checked != 1 || named.Output == anonymous.Output || strings.Count(named.Output, "TS7016") != 3 {
    t.Errorf("package change checked %d files: %q", named.Checked, named.Output)
  }

  esm := newResidentProject(t, []string{"--module", "node16", "--moduleResolution", "node16"})
  esm.configure(options)
  esm.disk.write("/project/src/use.mts", "import { x } from './missing'; export { x };\n")
  before := esm.compile("missing", ResidentChange{})
  const neighbor = "/project/src/missing.js"
  esm.disk.write(neighbor, value)
  after := esm.compile("neighbor", reload)
  delete(esm.disk.files, neighbor)
  removed := esm.compile("removed", reload)
  if !strings.Contains(before.Output, "TS2834") || !strings.Contains(after.Output, "TS2835") ||
    !strings.Contains(after.Output, "./missing.js") || removed.Output != before.Output {
    t.Errorf("extension advice: %q -> %q -> %q", before.Output, after.Output, removed.Output)
  }
}
