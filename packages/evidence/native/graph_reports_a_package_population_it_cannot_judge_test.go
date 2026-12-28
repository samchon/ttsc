package evidence

import (
  "encoding/json"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// refusingInputs answers from another reader, except for the one path that ends
// in refused, and counts the listings of every directory.
type refusingInputs struct {
  rule.ProjectInputReader
  refused  string
  listings map[string]int
}

func newRefusingInputs(refused string, answering rule.ProjectInputReader) *refusingInputs {
  return &refusingInputs{ProjectInputReader: answering, refused: refused, listings: map[string]int{}}
}

func (inputs *refusingInputs) refuses(name string) bool {
  return inputs.refused != "" && strings.HasSuffix(filepath.ToSlash(name), "/"+inputs.refused)
}

func (inputs *refusingInputs) ReadFile(name string) ([]byte, error) {
  if inputs.refuses(name) {
    return nil, fs.ErrPermission
  }
  return inputs.ProjectInputReader.ReadFile(name)
}

func (inputs *refusingInputs) ReadDir(name string) ([]os.DirEntry, error) {
  inputs.listings[filepath.ToSlash(name)]++
  if inputs.refuses(name) {
    return nil, fs.ErrPermission
  }
  return inputs.ProjectInputReader.ReadDir(name)
}

/**
 * Verifies a package reference that cannot be judged says so once, at its
 * cause, and accuses no citation.
 *
 * An empty population owes nothing, so each of these states would otherwise
 * read as full coverage. A citation of a unit that could not be read is not
 * wrong either.
 *
 * 1. Install a package whose entry forwards one function of a deeper module.
 * 2. Select it as a whole and by globs, and refuse one read or one listing.
 * 3. Require exactly one message per state, with and without a citation.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over files in memory with a reader that refuses one path, and every row requires the complete list of messages.
 * @evidence contracts/testing.md#independent-expectations Each row names its message from what it refused or selected; the package holds one public function, so nothing else can be owed.
 * @evidence contracts/testing.md#distinguishing-cases Globs without a file, an unlisted directory, an unread module alone and beside a readable one, an unread entry inside and outside the globs, and an entry without a selected kind differ. A function that withdraws itself is named as hidden only where the globs select it. The same package without a refusal owes its function, and a citation then settles it.
 * @evidence contracts/testing.md#execution-ownership TestGraphReportsAPackagePopulationItCannotJudge is a Go unit entry in the native test process. The refusal is an answer of the supplied reader, so no permission changes.
 */
func TestGraphReportsAPackagePopulationItCannotJudge(t *testing.T) {
  const (
    plain = "export function view(): void {}\n"
    cited = "import type { get } from 'sdk';\n/** @evidence {@link get} Shows the answer. */\nexport function view(): void {}\n"
    both  = "import type { get, secret } from 'sdk';\n/**\n * @evidence {@link get} Shows the answer.\n * @evidence {@link secret} Shows the secret.\n */\nexport function view(): void {}\n"
    entry = "node_modules/sdk/index.d.ts"
    deep  = "node_modules/sdk/deep/get.d.ts"
  )
  for _, c := range []struct {
    name, files, symbol, refused, source, want string
  }{
    {"a readable package", ``, "function", "", plain, "Missing acknowledgement for 'get'"},
    {"a cited package", ``, "function", "", cited, ""},
    {"a cited module of globs", `"deep/*.ts"`, "function", "", cited, ""},
    {"a withdrawn unit inside the globs", `"deep/*.ts"`, "function", "", both, "Hidden evidence target '{@link secret}'"},
    {"a withdrawn unit outside the globs", `"deep/get.d.ts"`, "function", "", both, "Unreachable evidence target '{@link secret}'"},
    {"globs without a file", `"absent/**"`, "function", "", plain, "matched no files inside package 'sdk' for "},
    {"an unlisted directory", `"**/*.ts"`, "function", "node_modules/sdk/deep", cited, "could not inspect TypeScript package 'sdk': permission denied. Fix"},
    {"an unread module alone", `"deep/get.d.ts"`, "function", deep, cited, "could not read TypeScript source '" + deep + "': permission denied. Fix"},
    {"an unread module beside another", `"deep/*.ts"`, "function", deep, cited, "could not read TypeScript source '" + deep + "': permission denied. Fix"},
    {"an unread entry outside the globs", `"deep/*.ts"`, "function", entry, cited, "could not read TypeScript entry '" + entry + "': permission denied. Fix"},
    {"an unread entry inside the globs", `"**/*.ts"`, "function", entry, cited, "could not read TypeScript source '" + entry + "': permission denied. Fix"},
    {"an unread entry", ``, "function", entry, cited, "could not read TypeScript entry '" + entry + "': permission denied. Fix"},
    {"an entry without the selected kind", ``, "property", "", plain, "reached no selected evidence units (property) from entry '" + entry + "'"},
  } {
    t.Run(c.name, func(t *testing.T) {
      g := newResidentGraph(t)
      g.host = newRefusingInputs(c.refused, g.files)
      selection := ""
      if c.files != "" {
        selection = `"files":[` + c.files + `],`
      }
      g.options = json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"typescript","package":"sdk",` + selection + `"symbol":"` + c.symbol + `"}}]}`)
      g.write("node_modules/sdk/package.json", `{"types":"./index.d.ts"}`)
      g.write(entry, "export * from './deep/get';\nexport * from './deep/secret';\n")
      g.write(deep, "export declare function get(): void;\n")
      g.write("node_modules/sdk/deep/secret.d.ts", "/** @internal */\nexport declare function secret(): void;\n")
      g.write("node_modules/sdk/deep/shape.d.ts", "export interface Shape {}\n")
      g.source("src/view.ts", c.source)
      reporter, _ := g.check()
      if c.want == "" {
        assertNoProblems(t, reporter.messages)
        return
      }
      if len(reporter.messages) != 1 || !strings.Contains(reporter.messages[0], c.want) {
        t.Fatalf("want one message with %q, got %q", c.want, reporter.messages)
      }
    })
  }
}
