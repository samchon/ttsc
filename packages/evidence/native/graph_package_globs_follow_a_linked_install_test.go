package evidence

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

/**
 * Verifies a package glob sees a package installed as a link.
 *
 * A workspace dependency is a link on every platform a package manager
 * supports: pnpm links by default, and npm and Yarn do the same for a linked
 * package. Enumerating the spelled path with a walker that treats a link as a
 * plain entry finds nothing, so the reference reports an empty population
 * instead of an unresolvable one — and an empty population demands nothing,
 * which reads as full coverage of work that was never checked.
 *
 *  1. Install the package outside `node_modules` and link it into place.
 *  2. Select it from the install directory and from a nested project with a trailing separator on the link target.
 *  3. Assert the operation behind the link is still demanded.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRuleAtRoot selects `@org/api` through the real directory link and its `lib/**` glob. Both projects must report the missing acknowledgement for `questions.get`.
 * @evidence contracts/testing.md#independent-expectations The expectation is authored from the install contract: a workspace dependency is a link, and a walker that treated the link as a plain entry would report an empty population that demands nothing, so the operation behind the link must still be owed.
 * @evidence contracts/testing.md#distinguishing-cases The first project uses an ordinary link. The nested project exercises an ancestor install with the trailing separator observed in pnpm's junction. Readlink verifies the trailing separator is present in the actual fixture.
 * @evidence contracts/testing.md#execution-ownership TestGraphPackageGlobsFollowALinkedInstall runs the graph rule in the native unit process with real temp files and directory links. Link creation or a missing target separator fails fixture preparation.
 */
func TestGraphPackageGlobsFollowALinkedInstall(t *testing.T) {
  root := t.TempDir()
  store := filepath.Join(root, "packages", "api")
  if err := os.MkdirAll(filepath.Join(store, "lib"), 0o755); err != nil {
    t.Fatal(err)
  }
  for name, content := range map[string]string{
    "package.json":           packageManifest,
    "lib/index.d.ts":         "export * as questions from \"./questions/get.js\";\n",
    "lib/questions/get.d.ts": "export declare function get(): void;\n",
  } {
    absolute := filepath.Join(store, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(absolute), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(absolute, []byte(content), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  for _, scenario := range []struct {
    name    string
    project string
    suffix  string
  }{
    {name: "ordinary", project: "."},
    {name: "ancestor_install_with_trailing_separator", project: "test", suffix: string(filepath.Separator)},
  } {
    t.Run(scenario.name, func(t *testing.T) {
      backend := filepath.Join(root, scenario.name)
      project := filepath.Join(backend, scenario.project)
      if err := os.MkdirAll(project, 0o755); err != nil {
        t.Fatal(err)
      }
      linked := filepath.Join(backend, "node_modules", "@org", "api")
      if err := os.MkdirAll(filepath.Dir(linked), 0o755); err != nil {
        t.Fatal(err)
      }
      if err := linkDirectory(t, store+scenario.suffix, linked); err != nil {
        t.Fatalf("the package link could not be created: %v", err)
      }
      target, err := os.Readlink(linked)
      if err != nil {
        t.Fatal(err)
      }
      if strings.HasSuffix(filepath.ToSlash(target), "/") != (scenario.suffix != "") {
        t.Fatalf("unexpected package link target %q", target)
      }
      assertProblemContains(t, runIndexRuleAtRoot(t, project, map[string]string{
        "src/views/detail.ts": "export function detail(): void {}\n",
      }, `{"claims":[{
        "type":"typescript",
        "files":["src/views/**"],
        "symbol":"function",
        "reference":{"type":"typescript","package":"@org/api","files":["lib/**"],"symbol":"function"}
      }]}`), "Missing acknowledgement for 'questions.get'")
    })
  }
}
