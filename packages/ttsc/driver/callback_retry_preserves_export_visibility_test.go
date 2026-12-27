package driver

import (
  "errors"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that a refused write leaves local exports visible on retry (#3554).
//
//  1. Load a module with a local export and a re-export.
//  2. Refuse the first JavaScript output and retry on the same Program.
//  3. Read the local declaration and both exports from the retried output.
//
// @evidence contracts/testing.md#behavioral-verification A real callback emit stops at the writer. The next emit runs the native declaration pass on the same checker.
// @evidence contracts/testing.md#independent-expectations The named local export needs a declaration of hidden. The external export still names x in the dependency.
// @evidence contracts/testing.md#distinguishing-cases The re-export triggers early visibility marking. A local export list needs a later mark that an interrupted JavaScript pass can miss.
// @evidence contracts/testing.md#execution-ownership TestCallbackRetryPreservesExportVisibility uses a memory project and two in-process writers and closes its session.
func TestCallbackRetryPreservesExportVisibility(t *testing.T) {
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"declaration":true,"noEmitOnError":false,"types":[],"lib":["es5"],"rootDir":"src","outDir":"dist","module":"commonjs","target":"es2020"},"include":["src"]}`)
  write("src/dep.ts", "export const x = 2;\n")
  write("src/index.ts", "const hidden = 1; export { hidden }; export { x } from \"./dep\";\n")
  session := openResidentSession(t, root, LoadProgramOptions{})
  defer session.Close()
  p := session.Program()
  refused := errors.New("refused JavaScript")
  var first string
  _, err := p.EmitWithPluginTransformer(rewriteEmitAlias, func(name tspath.RootedFilePath, _ string, _ *compiler.WriteFileData) error {
    first = string(name)
    return refused
  })
  if !errors.Is(err, refused) || !strings.HasSuffix(first, ".js") {
    t.Fatalf("first write %q: %v", first, err)
  }
  var declaration string
  got, err := p.EmitWithPluginTransformer(rewriteEmitAlias, func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
    if filepath.Base(string(name)) == "index.d.ts" {
      declaration = text
    }
    return nil
  })
  if err != nil || len(got) != 0 {
    t.Fatalf("retry failed: %v %v", got, err)
  }
  for _, want := range []string{"declare const hidden", "export { hidden }", `export { x } from "./dep"`} {
    if !strings.Contains(declaration, want) {
      t.Errorf("retry lost export visibility for %q in %q", want, declaration)
    }
  }
}
