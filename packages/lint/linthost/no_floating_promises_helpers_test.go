package linthost

import (
  "encoding/json"
  "maps"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// floatingPromiseFixture is a checked project whose main.ts a test asks for
// calls and signatures by their text.
type floatingPromiseFixture struct {
  t   *testing.T
  ctx *Context
}

// loadFloatingPromiseFixture checks files, of which one is main.ts, in memory.
func loadFloatingPromiseFixture(t *testing.T, files map[string]string) floatingPromiseFixture {
  t.Helper()
  config, err := json.Marshal(map[string]any{
    "files": slices.Sorted(maps.Keys(files)),
    "compilerOptions": map[string]any{
      "allowJs": true, "checkJs": true, "module": "commonjs", "noEmit": true, "skipDefaultLibCheck": true, "strict": true, "target": "ES2022",
    },
  })
  if err != nil {
    t.Fatal(err)
  }
  project := maps.Clone(files)
  project["tsconfig.json"] = string(config)
  root := memoryProjectRoot(t)
  program, diagnostics, err := loadMemoryProgram(t, root, project, loadProgramOptions{needsRuleChecker: true})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("no program: %v %v", err, diagnostics)
  }
  t.Cleanup(program.close)
  sources := program.userSourceFiles()
  main := slices.IndexFunc(sources, func(file *shimast.SourceFile) bool {
    return filepath.Base(string(file.FileName())) == "main.ts"
  })
  if main < 0 || program.checker == nil {
    t.Fatalf("the program has %d files and a checker: %t", len(sources), program.checker != nil)
  }
  return floatingPromiseFixture{t: t, ctx: &Context{File: sources[main], Checker: program.checker, CurrentDirectory: root}}
}

// callAt returns the innermost call at the first place that reads marker.
func (f floatingPromiseFixture) callAt(marker string) *shimast.CallExpression {
  f.t.Helper()
  offset := strings.Index(f.ctx.File.Text(), marker)
  if offset < 0 {
    f.t.Fatalf("the source holds no %q", marker)
  }
  node := shimast.GetNodeAtPosition(f.ctx.File, offset, false)
  for node != nil && node.Kind != shimast.KindCallExpression {
    node = node.Parent
  }
  if node == nil {
    f.t.Fatalf("no call at %q", marker)
  }
  return node.AsCallExpression()
}

// signaturesOf returns the call signatures of the method that a call names. The
// call has to name count of them, before the checker chooses one.
func (f floatingPromiseFixture) signaturesOf(call *shimast.CallExpression, count int) []*shimchecker.Signature {
  f.t.Helper()
  receiver, name := call.Expression.Expression(), identifierText(call.Expression.Name())
  property := f.ctx.Checker.GetPropertyOfType(f.ctx.Checker.GetTypeAtLocation(receiver), name)
  if property == nil {
    f.t.Fatalf("%s has no property %q", nodeText(f.ctx.File, receiver), name)
  }
  signatures := f.ctx.Checker.GetSignaturesOfType(
    f.ctx.Checker.GetTypeOfSymbolAtLocation(property, call.Expression),
    shimchecker.SignatureKindCall,
  )
  if len(signatures) != count {
    f.t.Fatalf("%s has %d signatures, want %d", nodeText(f.ctx.File, call.Expression), len(signatures), count)
  }
  return signatures
}

func runNoFloatingPromisesCase(
  t *testing.T,
  source string,
  options map[string]any,
) (int, string, string) {
  return runNoFloatingPromisesProjectCase(t, source, options, nil)
}

func runNoFloatingPromisesProjectCase(
  t *testing.T,
  source string,
  options map[string]any,
  extraSources map[string]string,
) (int, string, string) {
  t.Helper()
  root := seedLintProject(t, source)
  for name, text := range extraSources {
    writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text)
  }
  var setting any = "error"
  if options != nil {
    setting = []any{"error", options}
  }
  seedLintConfig(t, root, map[string]any{
    "rules": map[string]any{
      "typescript/no-floating-promises": setting,
    },
  })
  return runCommand(t, []string{
    "check",
    "--cwd", root,
    "--plugins-json", lintManifest(t),
  })
}
