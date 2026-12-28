package configloader

import (
  "fmt"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestTheChecksOfAPluginJudgeItsConfigs verifies which typed configs the
// compiler accepts under the project of their loader.
//
// A type error in a config stops the run, so a misspelled option that satisfies
// reports is not lost. Lint and strip let JavaScript habits pass, and banner has
// strict checks. No set of options accepts all that the two accept.
//
//  1. Compile configs under the checks of lint and strip: one of JavaScript
//     habits, one with a plain type error, one that relies on strict null checks,
//     one that expects an error at a JavaScript import and one that does not
//     parse.
//  2. Compile them under the checks of banner.
//  3. Compare the file and the code of every diagnostic, and whether the Program
//     holds the JavaScript module.
//
// @evidence contracts/testing.md#behavioral-verification The compiler that ttsx runs reads the project from the disk and reports on it.
// @evidence contracts/testing.md#independent-expectations The codes are those that the compiler publishes for each mistake. v0.41.2 had the same options for each plugin.
// @evidence contracts/testing.md#distinguishing-cases Each of two configs is accepted by one plugin and refused by the other, one is refused by one alone, and both refuse the type error.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary files. It builds nine Programs and starts no process.
func TestTheChecksOfAPluginJudgeItsConfigs(t *testing.T) {
  root, folder := realTempDir(t), realTempDir(t)
  for name, text := range map[string]string{
    "package.json": `{"name":"app","type":"module"}`,
    "parameter.ts": "export const shout = (text) => text.toUpperCase();\n",
    "list.ts":      "const lines = [];\nlines.push(\"line\");\nexport const list = lines.join();\n",
    "words.js":     "export function words(text, separator) {\n  return text.split(separator ?? \" \");\n}\n",
    "habits.config.ts": `import { list } from "./list.ts";
import { shout } from "./parameter.ts";
import { words } from "./words.js";

export default { text: shout(list), rest: words("a b") };
`,
    "expected.config.ts": `import { list } from "./list.ts";
// @ts-expect-error The module has no types.
import { words } from "./words.js";

export default { text: list, rest: words("a b") };
`,
    "wrong.config.ts": "const text: string = 1;\nexport default { text };\n",
    "union.config.ts": `type Result = { ok: true; text: string } | { ok: false; error: string };
const read = (): Result => ({ ok: true, text: "text" });
const result = read();
if (!result.ok) throw new Error(result.error);
export default { text: "text" };
`,
    "broken.config.ts": "export default \"text;\n",
  } {
    writeFile(t, filepath.Join(root, name), text)
  }
  for plugin, judged := range map[string]struct {
    checks map[string]any
    want   map[string][]string
  }{
    "lint": {LenientChecks(), map[string][]string{
      "habits.config.ts":   nil,
      "expected.config.ts": {"expected.config.ts TS2578"},
      "wrong.config.ts":    {"wrong.config.ts TS2322"},
      "union.config.ts":    {"union.config.ts TS2339"},
      "broken.config.ts":   {"broken.config.ts TS1002"},
    }},
    "banner": {map[string]any{"strict": true}, map[string][]string{
      "habits.config.ts":   {"habits.config.ts TS7016", "parameter.ts TS7006"},
      "expected.config.ts": nil,
      "wrong.config.ts":    {"wrong.config.ts TS2322"},
      "union.config.ts":    nil,
    }},
  } {
    for name, want := range judged.want {
      config := filepath.Join(root, name)
      loader := filepath.Join(folder, plugin, name, "loader.mts")
      project := filepath.Join(folder, plugin, name, "tsconfig.json")
      specifier, err := importSpecifier(filepath.Dir(loader), config)
      if err != nil {
        t.Fatal(err)
      }
      writeFile(t, loader, "import(\""+specifier+"\");\n")
      writeFile(t, project, Project(loader, config, filepath.Dir(loader), judged.checks))
      program, refused, err := driver.LoadProgram(filepath.Dir(loader), project, driver.LoadProgramOptions{})
      if err != nil || len(refused) != 0 {
        t.Errorf("%s: %s: the project is refused: %v %v", plugin, name, err, refused)
        continue
      }
      var got []string
      for _, diagnostic := range program.Diagnostics() {
        got = append(got, fmt.Sprintf("%s TS%d", filepath.Base(diagnostic.File), diagnostic.Code))
      }
      if !slices.Equal(got, want) {
        t.Errorf("%s: %s: the compiler reports %q, want %q", plugin, name, got, want)
      }
      // A file that was never read has no diagnostic either.
      if program.SourceFile(config) == nil {
        t.Errorf("%s: %s: the Program lacks the config", plugin, name)
      }
      held := program.SourceFile(filepath.Join(root, "words.js")) != nil
      if imported := name == "habits.config.ts" || name == "expected.config.ts"; held != (imported && plugin == "lint") {
        t.Errorf("%s: %s: the Program holds the JavaScript module: %t", plugin, name, held)
      }
      if err := program.Close(); err != nil {
        t.Errorf("%s: %s: %v", plugin, name, err)
      }
    }
  }
}
