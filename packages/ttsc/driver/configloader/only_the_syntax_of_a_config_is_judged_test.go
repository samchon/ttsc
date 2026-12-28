package configloader

import (
  "fmt"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestOnlyTheSyntaxOfAConfigIsJudged verifies which typed configs the compiler
// accepts under the project of their loader.
//
// Node runs any config that parses. Strict checks refuse an untyped parameter
// and a plain JavaScript import. Without them a falsy test narrows no union, and
// with strict null checks alone an empty array holds nothing.
//
//  1. Compile a config whose modules each break one of these sets of checks, and
//     one that has a plain type error.
//  2. Compile a config that does not parse.
//  3. Compare the file and the code of every diagnostic.
//
// @evidence contracts/testing.md#behavioral-verification The compiler that ttsx runs reads the project from the disk and reports on it.
// @evidence contracts/testing.md#independent-expectations Each module is a program that JavaScript accepts, and TS1002 is the compiler's published code for an unterminated string.
// @evidence contracts/testing.md#distinguishing-cases Every module is refused by another choice of checks, so no choice but none passes, and the broken config shows that the project still refuses.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over temporary files. It builds two Programs and starts no process.
func TestOnlyTheSyntaxOfAConfigIsJudged(t *testing.T) {
  root, folder := realTempDir(t), realTempDir(t)
  for name, text := range map[string]string{
    "package.json": `{"name":"app","type":"module"}`,
    "union.ts": `type Result = { ok: true; text: string } | { ok: false; error: string };
const read = (): Result => ({ ok: true, text: "text" });
const result = read();
if (!result.ok) throw new Error(result.error);
export const text = result.text;
`,
    "parameter.ts": "export const shout = (text) => text.toUpperCase();\n",
    "list.ts":      "const lines = [];\nlines.push(\"line\");\nexport const list = lines.join();\n",
    "words.js":     "export function words(text, separator) {\n  return text.split(separator ?? \" \");\n}\n",
    "wrong.ts":     "export const wrong: string = 1;\n",
    "plugin.config.ts": `import { list } from "./list.ts";
import { shout } from "./parameter.ts";
import { text } from "./union.ts";
import { words } from "./words.js";
import { wrong } from "./wrong.ts";

export default { text: shout(text), rest: [list, words("a b"), wrong] };
`,
    "broken.config.ts": "export default \"text;\n",
  } {
    writeFile(t, filepath.Join(root, name), text)
  }
  for name, want := range map[string][]string{
    "plugin.config.ts": nil,
    "broken.config.ts": {"broken.config.ts TS1002"},
  } {
    config := filepath.Join(root, name)
    loader := filepath.Join(folder, name, "loader.mts")
    project := filepath.Join(folder, name, "tsconfig.json")
    specifier, err := importSpecifier(filepath.Dir(loader), config)
    if err != nil {
      t.Fatal(err)
    }
    writeFile(t, loader, "import(\""+specifier+"\");\n")
    writeFile(t, project, Project(loader, config, filepath.Dir(loader)))
    program, refused, err := driver.LoadProgram(filepath.Dir(loader), project, driver.LoadProgramOptions{})
    if err != nil || len(refused) != 0 {
      t.Errorf("%s: the project is refused: %v %v", name, err, refused)
      continue
    }
    var got []string
    for _, diagnostic := range program.Diagnostics() {
      got = append(got, fmt.Sprintf("%s TS%d", filepath.Base(diagnostic.File), diagnostic.Code))
    }
    if !slices.Equal(got, want) {
      t.Errorf("%s: the compiler reports %q, want %q", name, got, want)
    }
    // A file that was never read has no diagnostic either.
    if program.SourceFile(config) == nil || want == nil && program.SourceFile(filepath.Join(root, "wrong.ts")) == nil {
      t.Errorf("%s: the Program lacks the config or its modules", name)
    }
    if err := program.Close(); err != nil {
      t.Errorf("%s: %v", name, err)
    }
  }
}
