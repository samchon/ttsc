package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestBoundaryReportsNameAFileByItsProjectPath verifies that the boundary rules
// name a file without an element by its path in the project.
//
// The whole path without its leading `/` names neither a file of the project
// nor one of the disk. A `path` selector sees the same text, so a pattern such
// as `src/shared/**` could not select the file.
//
//  1. Report an unknown target below the project directory by its relative path.
//  2. Report the same target by its whole path when the project lies elsewhere.
//  3. Allow only `src/shared/**` as a `path` of the unified rule, and print the
//     path of the target that stays forbidden.
//
// @evidence contracts/testing.md#behavioral-verification Both rules print the path the reader finds in the project, and the unified rule selects by it.
// @evidence contracts/testing.md#independent-expectations The authored file layout fixes each path before a rule runs.
// @evidence contracts/testing.md#distinguishing-cases A target inside the project stands beside the same target outside it, and a selected unknown path beside another one.
// @evidence contracts/testing.md#execution-ownership The engine and the fixture Program run in the lint Go process on files in temporary folders.
func TestBoundaryReportsNameAFileByItsProjectPath(t *testing.T) {
  const elements = `"elements": [{ "type": "app", "pattern": "src/app/**" }]`
  root := t.TempDir()
  main := filepath.Join(root, "src", "app", "main.ts")
  util := filepath.Join(root, "src", "shared", "util.ts")
  source := "import \"../shared/util\";\n"
  writeFile(t, main, source)
  writeFile(t, util, "export {};\n")
  for _, row := range []struct{ name, directory, want string }{
    {"inside", root, "src/shared/util.ts"},
    {"outside", t.TempDir(), filepath.ToSlash(util)},
  } {
    t.Run(row.name, func(t *testing.T) {
      engine := NewEngineWithResolver(InlineRuleResolver{
        Rules:   RuleConfig{"boundaries/no-unknown": SeverityError},
        Options: RuleOptionsMap{"boundaries/no-unknown": json.RawMessage("{" + elements + "}")},
      })
      engine.SetCurrentDirectory(row.directory)
      findings := engine.Run([]*shimast.SourceFile{parseTSFile(t, main, source)}, nil)
      if len(findings) != 1 || !strings.HasPrefix(findings[0].Message, `Imported file "`+row.want+`" does not match`) {
        t.Fatalf("no-unknown names the target %q: %+v", row.want, findings)
      }
    })
  }
  t.Run("dependencies", func(t *testing.T) {
    source := "import \"../shared/util\";\nimport \"../other/util\";\n"
    findings := runBoundaryRuleProgram(
      t,
      "boundaries/dependencies",
      "src/app/main.ts",
      source,
      "{"+elements+`, "checkUnknownLocals": true, "message": "to {{to.path}}",
        "policies": [{ "allow": { "to": { "path": "src/shared/**" } } }] }`,
      map[string]string{"src/shared/util.ts": "export {};\n", "src/other/util.ts": "export {};\n"},
      nil,
    )
    if len(findings) != 1 || findings[0].Message != "to src/other/util.ts" {
      t.Fatalf("dependencies selects and names by the project path: %+v", findings)
    }
  })
}
