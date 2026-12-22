package driver

import "testing"

// TestProgramLinkedDiagnosticsUseTheCurrentChecker verifies that a check
// contributor and the compiler use the same resident Program generation.
//
//  1. Check a project with a native type error and a linked finding.
//  2. Repeat the check and require the same answer from one contributor call.
//  3. Update the project and require both checks to see the changed source.
//  4. Apply after checking, then load the original input without the private protocol.
//
// @evidence contracts/testing.md#behavioral-verification A real driver Session runs native diagnostics and a registered checker-backed contributor over each generation. The test observes both findings, callback counts and the current Program and checker pointers. Its contributor requires public source access to leave the apply latch unset.
// @evidence contracts/testing.md#independent-expectations The literal type mismatch produces TS2322. The authored boolean-to-number edit changes the type queried by the contributor and removes the linked finding.
// @evidence contracts/testing.md#distinguishing-cases Full diagnostics run a check contributor, a selected-file query reads compiler diagnostics alone, repeat reuses both answers and an updated generation obtains its own answer. Applying afterwards must still work. Without the private opt-in, only compiler diagnostics appear.
// @evidence contracts/testing.md#execution-ownership The Go driver runner loads real temporary project inputs with the usual linked manifest and releases the Session after assertions.
func TestProgramLinkedDiagnosticsUseTheCurrentChecker(t *testing.T) {
  registry := pluginRegistry
  t.Cleanup(func() { pluginRegistry = registry })
  probe := &linkedDiagnosticsProbe{t: t}
  RegisterPlugin(probe)
  t.Setenv(LinkedPluginsEnv, `[{"name":"probe","stage":"check"}]`)
  t.Setenv(linkedCheckDiagnosticsEnv, "1")

  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["index.ts"]}`)
  original := "export let value = false;\nexport const checked: number = value;\n"
  file := write("index.ts", original)
  session := newIncrementalSession(t, root)
  defer session.Close()

  program := session.Program()
  probe.program = program
  if program.HasLinkedProgramPlugins() {
    t.Fatal("a linked diagnostic check must leave the ASTs eligible for reuse")
  }
  diagnostic := program.DiagnosticsForFiles(program.sourceFilesRaw())
  if !containsCode(diagnostic, 2322) || probe.calls != 0 {
    t.Fatalf("selected files: diagnostics=%v calls=%d", diagnostic, probe.calls)
  }
  for i := 0; i < 2; i++ {
    diagnostic = program.Diagnostics()
    if !containsCode(diagnostic, 2322) || !containsCode(diagnostic, 910001) || probe.calls != 1 {
      t.Fatalf("full check %d: diagnostics=%v calls=%d", i, diagnostic, probe.calls)
    }
  }

  changed := "export let value = 1;\nexport const checked: number = value;\n"
  write("index.ts", changed)
  session.Apply(file, changed)
  diagnostic = session.Program().Diagnostics()
  if len(diagnostic) != 0 || probe.calls != 2 {
    t.Fatalf("after edit: diagnostics=%v calls=%d", diagnostic, probe.calls)
  }
  if err := program.ApplyLinkedPlugins(); err != nil || !program.pluginsApplied {
    t.Fatalf("apply after analysis: applied=%v err=%v", program.pluginsApplied, err)
  }

  t.Setenv(linkedCheckDiagnosticsEnv, "")
  write("index.ts", original)
  ordinary := newIncrementalSession(t, root)
  defer ordinary.Close()
  diagnostic = ordinary.Program().Diagnostics()
  if !containsCode(diagnostic, 2322) || containsCode(diagnostic, 910001) || probe.calls != 2 {
    t.Fatalf("ordinary check: diagnostics=%v calls=%d", diagnostic, probe.calls)
  }
}

type linkedDiagnosticsProbe struct {
  t       *testing.T
  program *Program
  calls   int
}

func (p *linkedDiagnosticsProbe) CheckDiagnostics(program *Program, context PluginContext) []Diagnostic {
  p.calls++
  if program != p.program || program.Checker == nil || context.Entry.Name != "probe" {
    p.t.Fatal("linked diagnostics did not receive the owning Program and manifest entry")
  }
  file := program.SourceFiles()[0]
  if program.SourceFile(string(file.FileName())) != file || program.pluginsApplied {
    p.t.Fatal("source access changed the linked apply state during diagnostics")
  }
  statement := file.Statements.Nodes[0].AsVariableStatement()
  declaration := statement.DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
  typ := program.Checker.GetTypeAtLocation(declaration)
  if program.Checker.TypeToString(typ) == "boolean" {
    return []Diagnostic{{Code: 910001, Severity: SeverityError, Message: "the value is boolean"}}
  }
  return nil
}
