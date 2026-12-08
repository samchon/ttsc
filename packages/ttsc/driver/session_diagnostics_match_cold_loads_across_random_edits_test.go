package driver

import (
  "fmt"
  "math/rand/v2"
  "path/filepath"
  "strings"
  "testing"
)

// TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits verifies a resident
// Session that reuses semantic diagnostics answers exactly what a cold load
// answers after every edit of a seeded random sequence (#2011).
//
// Each divergence found by review — a retyped global, a global script made a
// module, a deferred global diagnostic after a syntax error, related
// information in a moved file, a re-parsed unchanged file, a retyped JSON
// value — took one edit someone thought of. This differential test draws the
// edits instead: every file has variants that exercise one of those
// mechanisms, and the oracle is the cold load, so a new divergence among their
// combinations fails here with its seed and edit history.
//
// Variants that keep a reuse refusal answering while they are in place — a
// deferred global diagnostic, a syntax error — would leave most generations
// fully checked, so a "reuse" profile draws without them and reaches the
// reuse paths, while the "all" profile keeps them.
//
//  1. Load a Session with IncrementalDiagnostics over a project of a global
//     script, a missing-global user, a declaration provider and its consumer,
//     an importer, a plain file and a JSON module with its reader.
//  2. For each profile and fixed seed, apply edits drawn from the files'
//     variants, including unchanged saves, and after every edit compare the
//     report and its related locations with a cold load.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with cold LoadProgram output including raw related locations and current SourceFiles.
// @evidence contracts/testing.md#independent-expectations The cold load of the same files is the oracle for every generation; the variants only choose inputs.
// @evidence contracts/testing.md#distinguishing-cases Variants cover global declarations retyped, removed or moved into a module, deferred global diagnostics, syntax errors, declaration-preserving and declaration-changing edits under related information, import edges added and removed, JSON values retyped, and unchanged saves; the reuse profile keeps generations reusing, and fixed seeds make every failure reproducible from the reported history. A missing related-information or same-text refusal is not reached at this size; the related-locations and unchanged-saves subtests own those.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions that the test closes; no native binary starts.
func TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits(t *testing.T) {
  type file struct {
    name     string
    variants []string
    // sticky marks the variants that keep a reuse refusal answering while
    // they are in place; the reuse profile draws the base variant instead.
    sticky map[int]bool
  }
  provider := "export interface Foo {\n  a: string;\n}\n"
  files := []file{
    {"globals.ts", []string{
      "declare var shared: number;\n",
      "declare var shared: string;\n",
      "export {};\ndeclare var shared: number;\n",
      "export {};\ndeclare global {\n  var shared: number;\n}\n",
      "export {};\ndeclare global {\n  var shared: string;\n}\n",
      "declare var other: number;\n",
    }, nil},
    {"user.ts", []string{
      "export const x: number = shared;\n",
      "export const x: string = shared;\n",
      "export const x = 1;\n",
    }, nil},
    {"alpha.ts", []string{
      "export function run(): void {}\n",
      "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\n",
    }, map[int]bool{1: true}},
    {"provider.ts", []string{
      provider,
      "\n\n" + provider,
      "\n\n\n\n\n" + provider,
      "export interface Foo {\n  a: string;\n  b: number;\n}\n",
      "export interface Foo {\n  a: string\n",
    }, map[int]bool{4: true}},
    {"consumer.ts", []string{
      "import type { Foo } from \"./provider\";\nexport const f: Foo = {};\n",
      "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n",
      "export const f = 1;\n",
    }, nil},
    {"beta.ts", []string{
      "export const beta: number = 1;\n",
      "export const beta: number = \"beta\";\n",
      "export const beta: number = ;\n",
    }, map[int]bool{2: true}},
    {"gamma.ts", []string{
      "export const gamma: number = 1;\n",
      "import { beta } from \"./beta\";\nexport const gamma: number = beta;\n",
      "import { beta } from \"./beta\";\nexport const gamma: string = beta;\n",
    }, nil},
    {"data.json", []string{
      `{"x": 1}`,
      `{"x": 2}`,
      `{"x": "s"}`,
    }, nil},
    {"reader.ts", []string{
      "import data from \"./data.json\";\nexport const n: number = data.x;\n",
      "export const n = 1;\n",
    }, nil},
  }

  for _, profile := range []struct {
    name   string
    sticky bool
    seeds  []uint64
  }{
    {"all", true, []uint64{1, 2, 3}},
    {"reuse", false, []uint64{4, 5, 6, 7}},
  } {
    for _, seed := range profile.seeds {
      t.Run(fmt.Sprintf("%s seed %d", profile.name, seed), func(t *testing.T) {
        root := t.TempDir()
        write := residentFixtureWriter(t, root)
        write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es2022"],"target":"es2022","module":"esnext","moduleResolution":"bundler","resolveJsonModule":true},"include":["src"]}`)
        for _, f := range files {
          write(filepath.Join("src", f.name), f.variants[0])
        }
        session := newIncrementalSession(t, root)
        defer session.Close()
        assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

        random := rand.New(rand.NewPCG(seed, seed))
        var history []string
        for step := 0; step < 40; step++ {
          f := files[random.IntN(len(files))]
          // A draw of the current variant is an unchanged save.
          variant := random.IntN(len(f.variants))
          if !profile.sticky && f.sticky[variant] {
            variant = 0
          }
          history = append(history, fmt.Sprintf("%s#%d", f.name, variant))
          text := f.variants[variant]
          location := write(filepath.Join("src", f.name), text)
          // Apply takes resident members only; the JSON module is one only
          // while its reader imports it, and an import brings it back from
          // disk.
          if session.Program().SourceFile(location) != nil {
            session.Apply(location, text)
          }
          label := fmt.Sprintf("%s seed %d step %d after %s", profile.name, seed, step, strings.Join(history, " "))
          assertMatchesCold(t, root, label, session.Program(), session.Program().Diagnostics())
        }
      })
    }
  }
}
