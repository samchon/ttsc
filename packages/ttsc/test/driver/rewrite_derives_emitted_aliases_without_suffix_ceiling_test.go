package driver_test

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverRewriteDerivesEmittedAliasesWithoutSuffixCeiling Verifies rewrites
// follow the name the emitter really gave an import.
//
// The emitter numbers a default import until the name is free, and keeps the
// source name of a namespace import. A rewriter that tried a few numbers would
// lose the call as soon as ordinary locals take them, and its message must name
// the alias it looked for.
//
//  1. Load a source whose locals take the first fifteen numbers of a default
//     and a namespace import.
//  2. Rewrite one call through each, and require both exports.
//  3. Register a call the source does not make, and require its refusal.
//
// @evidence contracts/testing.md#behavioral-verification EmitAll writes the script whose import declarations and exports are checked, and reports the absent call.
// @evidence contracts/testing.md#independent-expectations Fifteen authored locals leave 16 as the first free number; the replacements are literals of this case.
// @evidence contracts/testing.md#distinguishing-cases A numbered default import, an unnumbered namespace import and a method that is never called; the first free number 1 and decoys are held by the source-owned declaration case.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project in process; the end-to-end suite owns running emitted modules in Node.
func TestDriverRewriteDerivesEmittedAliasesWithoutSuffixCeiling(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "outDir": "bin",
    "strict": true
  },
  "files": ["index.ts", "plugin.ts", "space.ts"]
}
`)
  writeProjectFile(t, root, "plugin.ts", `export default { make(input: string): string { return input; } };
`)
  writeProjectFile(t, root, "space.ts", `export function make(input: string): string { return input; }
`)
  var source strings.Builder
  for i := 1; i < 16; i++ {
    fmt.Fprintf(&source, "const plugin_%d = %d;\nconst space_%d = %d;\n", i, i, i, i)
  }
  source.WriteString(`import plugin from "./plugin";
import * as space from "./space";
export const first = plugin.make("input");
export const second = space.make("input");
`)
  writeProjectFile(t, root, "index.ts", source.String())

  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: diagnostics=%#v err=%v", diagnostics, err)
  }
  defer program.Close()
  file := program.SourceFile(filepath.Join(root, "index.ts"))
  if file == nil {
    t.Fatal("SourceFile did not find index.ts")
  }
  js := ""
  write := func(name shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    if filepath.Base(string(name)) == "index.js" {
      js = text
    }
    return nil
  }
  rewrites := driver.NewRewriteSet()
  rewrites.Add(driver.Rewrite{File: file, RootName: "plugin", Method: "make", Replacement: `"default"`, ConsumeParens: true})
  rewrites.Add(driver.Rewrite{File: file, RootName: "space", Method: "make", Replacement: `"namespace"`, ConsumeParens: true})
  if _, diagnostics, err = program.EmitAll(rewrites, write); err != nil || len(diagnostics) != 0 {
    t.Fatalf("emit: diagnostics=%#v err=%v", diagnostics, err)
  }
  for _, want := range []string{
    `const plugin_16 = __importDefault(require("./plugin"));`,
    `const space = __importStar(require("./space"));`,
    `exports.first = "default";`,
    `exports.second = "namespace";`,
  } {
    if !strings.Contains(js, want) {
      t.Errorf("the script lacks %s\n%s", want, js)
    }
  }

  missing := driver.NewRewriteSet()
  missing.Add(driver.Rewrite{File: file, RootName: "plugin", Method: "other", Replacement: `"unreachable"`, ConsumeParens: true})
  _, diagnostics, err = program.EmitAll(missing, write)
  if err != nil {
    t.Fatal(err)
  }
  messages := []string{}
  for _, diagnostic := range diagnostics {
    messages = append(messages, diagnostic.String())
  }
  message := strings.Join(messages, "\n")
  for _, want := range []string{"could not locate plugin.other", "tried roots [plugin_16.default]", "index.js"} {
    if !strings.Contains(message, want) {
      t.Errorf("the refusal lacks %q: %s", want, message)
    }
  }
}
