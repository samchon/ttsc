package driver

import (
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that a callback cannot introduce or hide a module error (#3554).
//
//  1. Import a mapped function beside an absent module.
//  2. Rewrite the resolved import for output before the first report.
//  3. Check full, selected and repeated reports and the final output spelling.
//
// @evidence contracts/testing.md#behavioral-verification An unguarded callback changes the compiler literal in place. The same resident Program then answers both diagnostic scopes.
// @evidence contracts/testing.md#independent-expectations Only dep.ts exists under the path mapping. Only the missing import on line two warrants TS2307.
// @evidence contracts/testing.md#distinguishing-cases A stale checker can report the output path. Suppressing all missing-module errors would also hide the real failure.
// @evidence contracts/testing.md#execution-ownership TestCallbackReportKeepsParsedFailures closes its in-memory session and supplies an in-process writer.
func TestCallbackReportKeepsParsedFailures(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"declaration":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"rootDir":"src","outDir":"dist","module":"commonjs","target":"es2020","paths":{"@/*":["./src/*"]}},"include":["src"]}`)
  write("src/dep.ts", "export default function make(): number { return 42; }\n")
  index := write("src/index.ts", "import make from \"@/dep\";\nimport missing from \"@/missing\";\nexport const item = make();\nexport const other = missing();\n")
  session := openResidentSession(t, root, LoadProgramOptions{IncrementalDiagnostics: true})
  defer session.Close()
  p := session.Program()
  got, err := p.EmitWithPluginTransformer(rewriteEmitAlias, func(tspath.RootedFilePath, string, *compiler.WriteFileData) error {
    return nil
  })
  if err != nil || len(got) != 0 {
    t.Fatalf("callback emit: %v %v", got, err)
  }
  source := p.SourceFile(index)
  for _, files := range [][]*ast.SourceFile{nil, {source}, nil} {
    report := p.DiagnosticsForFiles(files)
    if len(report) != 1 || report[0].Code != 2307 || report[0].Line != 2 || !strings.Contains(report[0].Message, "@/missing") {
      t.Errorf("expected only the missing parsed import (selected=%v): %v", files != nil, report)
    }
    if name := source.Imports()[0].Text(); name != "./dep" {
      t.Errorf("diagnostics left the callback import as %q", name)
    }
  }
}
