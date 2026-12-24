package linthost

import (
  "fmt"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestAssertionsBetweenTypesOfOneName verifies that an assertion between two
// different types is no needless one because both print the same text
// (samchon/ttsc#2986).
//
// The types of each pair are assignable to each other, so only their members
// tell them apart. Without the assertion the expression has another type.
//
//  1. Declare two interfaces of one name in two modules, and two long object
//     types that differ behind the length at which the printer cuts them.
//  2. Assert a value of the one to the other and to its own type.
//  3. Compare the reported lines of both rules that ask whether a type changes.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs both registered rules with the checker of a real Program, which loads the identity query of the compiler.
// @evidence contracts/testing.md#independent-expectations One authored type has an optional member that the other lacks, so an assertion between them changes the type; one to the declared type does not.
// @evidence contracts/testing.md#distinguishing-cases Each silent assertion stands before a reported one to the own type. A third interface repeats the members under the same name, which is no change either.
// @evidence contracts/testing.md#execution-ownership In-process rules over one Program of a temporary project.
func TestAssertionsBetweenTypesOfOneName(t *testing.T) {
  long := func(hidden string) string {
    members := make([]string, 0, 30)
    for i := range 30 {
      kind := "string"
      if i == 20 {
        kind = hidden
      }
      members = append(members, fmt.Sprintf("member%02d: %s", i, kind))
    }
    return "export declare const long: { " + strings.Join(members, "; ") + " };\n"
  }
  const box = "export interface Box { value: string }\n"
  root := t.TempDir()
  writeFile(t, filepath.Join(root, "tsconfig.json"), lintProjectConfig(t, "main.ts"))
  for name, text := range map[string]string{
    "a.ts": box + long("{}"),
    "b.ts": "export interface Box { value: string; extra?: number }\n" + long("{ extra?: number }"),
    "c.ts": box,
    "main.ts": `import * as a from "./a";
import * as b from "./b";
import * as c from "./c";
declare const box: a.Box, maybe: a.Box | undefined, perhaps: typeof a.long | null;
box as b.Box;
box as a.Box;
box as c.Box;
a.long as typeof b.long;
a.long as typeof a.long;
maybe as b.Box;
maybe as a.Box;
perhaps as typeof b.long;
perhaps as typeof a.long;
`,
  } {
    writeFile(t, filepath.Join(root, "src", name), text)
  }
  prog, diagnostics, err := loadFixtureProgram(t, root, loadProgramOptions{needsRuleChecker: true})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load Program: diagnostics=%v err=%v", diagnostics, err)
  }
  defer prog.close()
  files := slices.DeleteFunc(slices.Clone(prog.userSourceFiles()), func(file *shimast.SourceFile) bool {
    return filepath.Base(string(file.FileName())) != "main.ts"
  })
  if len(files) != 1 {
    t.Fatalf("the Program has %d main files, want 1", len(files))
  }
  for rule, want := range map[string][]int{
    "typescript/no-unnecessary-type-assertion":     {6, 7, 9},
    "typescript/non-nullable-type-assertion-style": {11, 13},
  } {
    var lines []int
    for _, finding := range NewEngine(RuleConfig{rule: SeverityError}).Run(files, prog.checker) {
      if finding.engineFailure {
        t.Fatalf("%s failed: %s", rule, finding.Message)
      }
      lines = append(lines, 1+strings.Count(files[0].Text()[:finding.Pos], "\n"))
    }
    slices.Sort(lines)
    if !slices.Equal(lines, want) {
      t.Errorf("%s reports the lines %v, want %v", rule, lines, want)
    }
  }
}
