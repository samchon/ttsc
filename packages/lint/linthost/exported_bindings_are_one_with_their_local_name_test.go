package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestExportedBindingsAreOneWithTheirLocalName verifies that a rule about a
// binding follows it through each write inside the module that exports it.
//
// The compiler keeps two symbols for an exported declaration. A shorthand target
// resolves to the local one and the declaration to the exported one, so without
// the step between them the write looks like one of another binding.
//
//  1. Write to an exported and to a plain class, directly and through a
//     shorthand target.
//  2. Require one finding at every write, and none at a property of the name.
//
// @evidence contracts/testing.md#behavioral-verification no-class-assign runs with the checker of a loaded Program, and the text of each finding is compared.
// @evidence contracts/testing.md#independent-expectations ECMAScript assigns the binding itself in both forms, and the authored source marks no other write.
// @evidence contracts/testing.md#distinguishing-cases An exported class differs from a plain one, a shorthand target from a direct one, and a written name from a renamed key.
// @evidence contracts/testing.md#execution-ownership The Program holds texts in memory; no command or project folder takes part.
func TestExportedBindingsAreOneWithTheirLocalName(t *testing.T) {
  runBesideOthers(t)
  const source = "export class Shared {}\nclass Plain {}\ndeclare const other: any;\nlet kept: any;\n" +
    "({ Shared } = other);\nShared = other;\n({ Plain } = other);\nPlain = other;\n({ Shared: kept } = other);\n"
  program, _, err := loadMemoryProgram(t, memoryProjectRoot(t), map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","types":[]},"files":["main.ts"]}`,
    "main.ts":       source,
  }, loadProgramOptions{forceNoEmit: true, needsRuleChecker: true})
  if err != nil || program == nil || program.checker == nil {
    t.Fatalf("load: program %v, error %v", program != nil, err)
  }
  defer program.close()
  engine, err := newRuleSnapshotEngine("no-class-assign", nil)
  if err != nil {
    t.Fatal(err)
  }
  var got []string
  for _, file := range program.userSourceFiles() {
    for _, finding := range engine.Run([]*shimast.SourceFile{file}, program.checker) {
      got = append(got, source[finding.Pos:finding.End])
    }
  }
  if want := []string{"Shared", "Shared", "Plain", "Plain"}; !reflect.DeepEqual(got, want) {
    t.Errorf("the writes reported are %q, want %q", got, want)
  }
}
