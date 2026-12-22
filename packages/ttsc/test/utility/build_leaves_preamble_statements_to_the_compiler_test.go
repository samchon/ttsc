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

// TestUtilityBuildLeavesPreambleStatementsToTheCompiler verifies every part of a
// preamble reaches every output once (samchon/ttsc#2718, samchon/ttsc#2736).
//
// The compiler prints a statement in its own form, and it trims the lines of a
// comment and ends them with the project's newLine. The host looked for the
// source text, did not find it and put it above the output again.
//
//  1. Build with a preamble of a comment and an annotated declaration.
//  2. Build in CRLF with a comment that has a blank line and a trailing space,
//     followed by one that the declaration file loses.
//  3. Require the whole script and the whole declaration file of each.
//
// @evidence contracts/testing.md#behavioral-verification The build command writes both outputs of one source, and each file is compared whole.
// @evidence contracts/testing.md#independent-expectations All outputs are authored literals of the script and the declarations.
// @evidence contracts/testing.md#distinguishing-cases The annotation changes the statement in both outputs, the compiler spells one comment another way, and only the declaration file needs a comment back.
// @evidence contracts/testing.md#execution-ownership The command receives its plugin and streams as values and runs in the test process over a temporary project.
func TestUtilityBuildLeavesPreambleStatementsToTheCompiler(t *testing.T) {
  t.Parallel()
  for _, row := range []struct {
    newLine, preamble, script, declaration string
  }{
    {
      newLine:     "lf",
      preamble:    "/* banner */\nexport const marker: number = 7;\n",
      script:      "/* banner */\nexport const marker = 7;\nexport const value = 1;\n",
      declaration: "/* banner */\nexport declare const marker: number;\nexport declare const value = 1;\n",
    },
    {
      newLine:     "crlf",
      preamble:    "/**\n * One.\n * \n * Two.  \n */\n\n/* plain */\n",
      script:      "/**\r\n * One.\r\n *\r\n * Two.\r\n */\r\n/* plain */\r\nexport const value = 1;\r\n",
      declaration: "/* plain */\r\n/**\r\n * One.\r\n *\r\n * Two.\r\n */\r\nexport declare const value = 1;\r\n",
    },
  } {
    root := t.TempDir()
    writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"types":[],"module":"esnext","target":"es2020","declaration":true,"newLine":"`+row.newLine+`","rootDir":".","outDir":"bin"},"files":["main.ts"]}`)
    writeProjectFile(t, root, "main.ts", "export const value = 1;\n")
    code, out, errOut := runUtility(utilityRunBuild, []string{"--cwd", root, "--emit", "--plugins-json", `[{"name":"pre","stage":"transform"}]`},
      statementPreamblePlugin(row.preamble))
    if code != 0 || out != "" || errOut != "" {
      t.Fatalf("%s build: code=%d stdout=%q stderr=%q", row.newLine, code, out, errOut)
    }
    for name, want := range map[string]string{"main.js": row.script, "main.d.ts": row.declaration} {
      if text, err := os.ReadFile(filepath.Join(root, "bin", name)); err != nil || string(text) != want {
        t.Errorf("%s of %s holds %q, %v; want %q", name, row.newLine, text, err, want)
      }
    }
  }
}
