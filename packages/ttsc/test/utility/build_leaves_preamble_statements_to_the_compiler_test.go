package ttsc_test

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// statementPreamblePlugin puts its text above every source.
type statementPreamblePlugin string

func (plugin statementPreamblePlugin) SourcePreamble(driver.PluginContext) (string, error) {
  return string(plugin), nil
}

// TestUtilityBuildLeavesPreambleStatementsToTheCompiler verifies a preamble with
// a statement reaches every output once (samchon/ttsc#2718).
//
// The compiler prints a statement in its own form. The host looked for the
// source text, did not find it and put it above the output again.
//
//  1. Build with a preamble of a comment and an annotated declaration.
//  2. Require the whole script and the whole declaration file.
//
// @evidence contracts/testing.md#behavioral-verification The build command writes both outputs of one source, and each file is compared whole.
// @evidence contracts/testing.md#independent-expectations Both outputs are authored literals of the script and the declarations.
// @evidence contracts/testing.md#distinguishing-cases The annotation changes the statement in both outputs, while the comment in front of it stays the text of the source.
// @evidence contracts/testing.md#execution-ownership The command receives its plugin and streams as values and runs in the test process over a temporary project.
func TestUtilityBuildLeavesPreambleStatementsToTheCompiler(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"types":[],"module":"esnext","target":"es2020","declaration":true,"rootDir":".","outDir":"bin"},"files":["main.ts"]}`)
  writeProjectFile(t, root, "main.ts", "export const value = 1;\n")
  code, out, errOut := runUtility(utilityRunBuild, []string{"--cwd", root, "--emit", "--plugins-json", `[{"name":"pre","stage":"transform"}]`},
    statementPreamblePlugin("/* banner */\nexport const marker: number = 7;\n"))
  if code != 0 || out != "" || errOut != "" {
    t.Fatalf("build: code=%d stdout=%q stderr=%q", code, out, errOut)
  }
  for name, want := range map[string]string{
    "main.js":   "/* banner */\nexport const marker = 7;\nexport const value = 1;\n",
    "main.d.ts": "/* banner */\nexport declare const marker: number;\nexport declare const value = 1;\n",
  } {
    if text, err := os.ReadFile(filepath.Join(root, "bin", name)); err != nil || string(text) != want {
      t.Errorf("%s holds %q, %v; want %q", name, text, err, want)
    }
  }
}
