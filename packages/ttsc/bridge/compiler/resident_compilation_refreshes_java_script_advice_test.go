package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRefreshesJavaScriptAdvice verifies that TS7016 follows
// the package metadata even when the JavaScript target stays put (#3320).
//
//  1. Import a package without an identity, then supply its name and version.
//  2. Name two different hidden declarations and remove the metadata again.
//  3. Check how much work each reload and a final unchanged request require.
//
// @evidence contracts/testing.md#behavioral-verification The resident compiler reloads the same importer after each manifest edit and prints its diagnostics.
// @evidence contracts/testing.md#independent-expectations A fresh upstream command on a copy of the disk supplies the complete output. Each hidden declaration has its own name.
// @evidence contracts/testing.md#distinguishing-cases A path comparison misses the new advice. Clearing the whole project also checks the unrelated file.
// @evidence contracts/testing.md#execution-ownership Both compilers use the Go unit's in-memory filesystem and run in this process.
func TestResidentCompilationRefreshesJavaScriptAdvice(t *testing.T) {
  const folder = "/project/node_modules/pkg/"
  const anonymous = `{"exports":"./index.js"}`
  const named = `{"exports":"./index.js","name":"pkg","version":"1.0.0"`
  project := newResidentProject(t, nil)
  project.configure(`"noEmit":true,"declaration":false,"allowJs":false,"noImplicitAny":true`)
  project.edit("src/other.ts", 0)
  project.disk.write("/project/src/a.ts", "import { x } from 'pkg'; export { x };\n")
  project.disk.write(folder+"index.js", "export const x = 1;\n")
  project.disk.write(folder+"hidden-a.d.ts", "export declare const x: number;\n")
  project.disk.write(folder+"hidden-b.d.ts", "export declare const x: string;\n")
  compile := func(stage, manifest string) string {
    t.Helper()
    project.disk.write(folder+"package.json", manifest)
    result := project.compile(stage, ResidentChange{Invalidate: true})
    if !strings.Contains(result.Output, "TS7016") {
      t.Fatalf("%s: missing TS7016 in %q", stage, result.Output)
    }
    if stage != "anonymous" && result.Checked != 1 {
      t.Errorf("%s: checked %d files, want only the importer", stage, result.Checked)
    }
    return result.Output
  }
  original := compile("anonymous", anonymous)
  if compile("package advice", named+"}") == original {
    t.Fatal("adding a package identity supplied no advice")
  }
  for _, file := range []string{"hidden-a.d.ts", "hidden-b.d.ts"} {
    if output := compile(file, named+`,"types":"./`+file+`"}`); !strings.Contains(output, file) {
      t.Errorf("missing %s in %q", file, output)
    }
  }
  if compile("remove identity", anonymous) != original {
    t.Error("removing the package identity retained advice")
  }
  if again := project.compile("unchanged", ResidentChange{Complete: true}); again.Checked != 0 {
    t.Errorf("checked %d files on an unchanged request", again.Checked)
  }
}
