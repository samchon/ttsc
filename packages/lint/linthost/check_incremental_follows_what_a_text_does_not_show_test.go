//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckIncrementalFollowsWhatATextDoesNotShow verifies a later one-shot
// check lints a file again when something other than its text or the declarations
// of its imports moved what its rules read.
//
// The persisted findings of a file stood while its text stood and the compiler
// did not check it again. The compiler compares declaration output, which has no
// documentation comments under removeComments, so a new `@deprecated` reached no
// importer (samchon/ttsc#2929). A package.json decides whether a file without an
// import is a module, and a check that leaves a file to another workspace package
// saved it with findings nothing stood for any more (samchon/ttsc#2930).
//
//  1. Check a project and edit a function body twice, first to settle the
//     compiler's signature. Require that the second edit lints its file alone and
//     that an unchanged check lints none.
//  2. Deprecate the function, and require the finding in a file that imports it
//     through another one. An unchanged check replays it without linting.
//  3. Make the package a module package and a script package again, and require
//     the finding only a script has.
//  4. Move the type and the import target of a file while another package owns
//     it. Take the package out of the workspace, and require both findings.
//  5. Do the same with an import that a rule resolves through the checker, so
//     that no import target tells of the move.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO's command body runs separate invocations that share only the incremental directory. Their printed reports and the number of linted files are compared.
// @evidence contracts/testing.md#independent-expectations The deprecation, the package type, the return type and the created file of each step decide what each rule has to report.
// @evidence contracts/testing.md#distinguishing-cases A body edit that moves nothing for importers separates from a comment that does, and both from no edit at all. The findings appear and leave with the package type.
// @evidence contracts/testing.md#execution-ownership Temporary project and incremental directories with buffered IO, in process, with packages supplied to the workspace discovery.
func TestCheckIncrementalFollowsWhatATextDoesNotShow(t *testing.T) {
  runBesideOthers(t)
  // checker returns a check of root that keeps its state in one directory. It
  // answers the report and the number of files it linted.
  checker := func(t *testing.T, root string) func(step string) (string, int) {
    incremental := t.TempDir()
    return func(step string) (string, int) {
      t.Helper()
      observations := filepath.Join(t.TempDir(), "observations.json")
      var stdout, stderr bytes.Buffer
      fixtureProcess.checkProject([]string{
        "--cwd=" + root,
        "--tsconfig=tsconfig.json",
        "--plugins-json=" + lintManifest(t),
        "--workspace-projects",
        "--check-observations-json=" + observations,
        "--check-incremental-dir=" + incremental,
      }, &stdout, &stderr, suppliedPackages(), nil)
      raw, err := os.ReadFile(observations)
      if err != nil {
        t.Fatalf("%s: %v\n%s", step, err, stderr.String())
      }
      var observed struct {
        LintedFiles int `json:"lintedFiles"`
      }
      if err := json.Unmarshal(raw, &observed); err != nil {
        t.Fatalf("%s: %v", step, err)
      }
      return stderr.String(), observed.LintedFiles
    }
  }

  t.Run("one project", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    write := func(name, text string) { writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text) }
    api := func(comment, body string) func() {
      return func() { write("src/api.ts", comment+"export function load(): number {\n  return "+body+";\n}\n") }
    }
    packageOf := func(kind string) func() {
      return func() { write("package.json", `{"name":"app","type":"`+kind+`"}`) }
    }
    write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES5"],"strict":true,"noEmit":true,"removeComments":true,"target":"es2022","module":"nodenext","moduleDetection":"auto","types":[]},"include":["src/*.ts"]}`)
    seedLintRules(t, root, map[string]string{
      "no-inner-declarations":    "error",
      "typescript/no-deprecated": "error",
    })
    packageOf("commonjs")()
    api("", "1")()
    write("src/again.ts", "export { load } from \"./api.js\";\n")
    write("src/user.ts", "import { load } from \"./again.js\";\nload();\n")
    write("src/plain.ts", "{\n  function inner(): void {}\n  inner();\n}\n")

    const deprecated = "/** @deprecated Use another. */\n"
    check := checker(t, root)
    for _, step := range []struct {
      name                     string
      move                     func()
      inner, deprecated, files int
    }{
      {"the first check", func() {}, 1, 0, 4},
      {"an edit that settles the signature", api("", "2"), 1, 0, -1},
      {"an edit that moves nothing", api("", "3"), 1, 0, 1},
      {"an unchanged check", func() {}, 1, 0, 0},
      {"a deprecation", api(deprecated, "3"), 1, 1, 3},
      {"an unchanged check after it", func() {}, 1, 1, 0},
      {"a module package", packageOf("module"), 0, 1, -1},
      {"a script package", packageOf("commonjs"), 1, 1, -1},
      {"the deprecation taken back", api("", "3"), 1, 0, 3},
    } {
      step.move()
      report, files := check(step.name)
      inner := strings.Count(report, "[no-inner-declarations]")
      found := strings.Count(report, "[typescript/no-deprecated]")
      if inner != step.inner || found != step.deprecated || (step.files >= 0 && files != step.files) {
        t.Errorf("%s: %d inner declarations, %d deprecated uses and %d linted files, want %d, %d and %d\n%s",
          step.name, inner, found, files, step.inner, step.deprecated, step.files, report)
      }
    }
  })

  t.Run("a file another package owns for a while", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    write := func(name, text string) { writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text) }
    const alone, together = "packages: [packages/*, '!packages/api']\n", "packages: [packages/*]\n"
    write("pnpm-workspace.yaml", alone)
    write("package.json", `{"name":"app"}`)
    write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES5"],"strict":true,"noEmit":true,"target":"es2022","module":"esnext","moduleResolution":"bundler","types":[]},"files":["src/main.ts","src/load.ts"]}`)
    write("lint.config.json", `{"rules":{
      "typescript/no-floating-promises": "error",
      "boundaries/element-types": ["error", {"rules": [{"from": "api", "disallow": "private"}], "elements": [
        {"type": "api", "pattern": "packages/api/src/*.ts"},
        {"type": "private", "pattern": "packages/api/src/private/**"}
      ]}]
    }}`)
    write("src/main.ts", "import \"../packages/api/src/index\";\n")
    write("src/load.ts", "export declare function load(): number;\n")
    write("packages/api/package.json", `{"name":"api"}`)
    write("packages/api/tsconfig.json", `{"files":["src/index.ts"]}`)
    write("packages/api/src/index.ts", "import { load } from \"../../../src/load\";\n// @ts-ignore\nimport \"./private/script\";\nload();\n")
    if err := os.MkdirAll(filepath.Join(root, "packages", "api", "src", "private"), 0o755); err != nil {
      t.Fatal(err)
    }

    check := checker(t, root)
    for _, step := range []struct {
      name            string
      move            func()
      promises, edges int
    }{
      {"the file of the project", func() {}, 0, 0},
      {"the file of the other package", func() {
        write("pnpm-workspace.yaml", together)
        write("src/load.ts", "export declare function load(): Promise<number>;\n")
        write("packages/api/src/private/script.js", "export {};\n")
      }, 0, 0},
      {"the file of the project again", func() { write("pnpm-workspace.yaml", alone) }, 1, 1},
      {"an unchanged check", func() {}, 1, 1},
    } {
      step.move()
      report, _ := check(step.name)
      promises := strings.Count(report, "[typescript/no-floating-promises]")
      edges := strings.Count(report, "[boundaries/element-types]")
      if promises != step.promises || edges != step.edges {
        t.Errorf("%s: %d floating promises and %d forbidden imports, want %d and %d\n%s",
          step.name, promises, edges, step.promises, step.edges, report)
      }
    }
  })

  t.Run("an import the checker resolves for a rule", func(t *testing.T) {
    t.Parallel()
    root := realProjectPath(t.TempDir())
    write := func(name, text string) { writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text) }
    const alone, together = "packages: [packages/*, '!packages/api']\n", "packages: [packages/*]\n"
    write("pnpm-workspace.yaml", alone)
    write("package.json", `{"name":"app"}`)
    write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"lib":["ES5"],"strict":true,"noEmit":true,"target":"es2022","module":"esnext","moduleResolution":"bundler","types":[]},"files":["src/main.ts"]}`)
    // A rule that records the target would run every such rule again.
    write("lint.config.json", `{"rules":{
      "boundaries/dependencies": ["error", {
        "default": "allow",
        "policies": [{"from": "api", "disallow": "flat"}],
        "elements": [
          {"type": "api", "pattern": "packages/api/src/index.ts"},
          {"type": "flat", "pattern": "packages/api/src/part.ts"}
        ]
      }]
    }}`)
    write("src/main.ts", "import \"../packages/api/src/index\";\n")
    write("packages/api/package.json", `{"name":"api"}`)
    write("packages/api/tsconfig.json", `{"files":["src/index.ts"]}`)
    write("packages/api/src/index.ts", "export { part } from \"./part\";\n")
    write("packages/api/src/part/index.ts", "export const part = 1;\n")

    check := checker(t, root)
    for _, step := range []struct {
      name  string
      move  func()
      edges int
    }{
      {"the file of the project", func() {}, 0},
      {"the file of the other package", func() {
        write("pnpm-workspace.yaml", together)
        write("packages/api/src/part.ts", "export const part = 1;\n")
      }, 0},
      {"the file of the project again", func() { write("pnpm-workspace.yaml", alone) }, 1},
      {"an unchanged check", func() {}, 1},
    } {
      step.move()
      report, _ := check(step.name)
      if edges := strings.Count(report, "[boundaries/dependencies]"); edges != step.edges {
        t.Errorf("%s: %d forbidden imports, want %d\n%s", step.name, edges, step.edges, report)
      }
    }
  })
}
