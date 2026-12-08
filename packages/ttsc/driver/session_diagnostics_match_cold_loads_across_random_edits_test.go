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
// information in a moved file, a re-parsed unchanged file — took one edit
// someone thought of. This differential test draws the edits instead: every
// file has variants that exercise one of those mechanisms, and the oracle is
// the cold load, so a new divergence among their combinations fails here with
// its seed and edit history.
//
//  1. Load a Session with IncrementalDiagnostics over a project of a global
//     script, a missing-global user, a declaration provider and its consumer,
//     an importer and a plain file.
//  2. For each fixed seed, apply edits drawn from the files' variants,
//     including unchanged saves, and after every edit compare the report and
//     its related locations with a cold load.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with cold LoadProgram output including raw related locations and current SourceFiles.
// @evidence contracts/testing.md#independent-expectations The cold load of the same files is the oracle for every generation; the variants only choose inputs.
// @evidence contracts/testing.md#distinguishing-cases Variants cover global declarations retyped, removed or moved into a module, deferred global diagnostics, syntax errors, declaration-preserving and declaration-changing edits under related information, import edges added and removed, and unchanged saves; fixed seeds make every failure reproducible from the reported history.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with an in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits(t *testing.T) {
  type file struct {
    name     string
    variants []string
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
    }},
    {"user.ts", []string{
      "export const x: number = shared;\n",
      "export const x: string = shared;\n",
      "export const x = 1;\n",
    }},
    {"alpha.ts", []string{
      "export function run(): void {}\n",
      "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\n",
    }},
    {"provider.ts", []string{
      provider,
      "\n\n" + provider,
      "\n\n\n\n\n" + provider,
      "export interface Foo {\n  a: string;\n  b: number;\n}\n",
      "export interface Foo {\n  a: string\n",
    }},
    {"consumer.ts", []string{
      "import type { Foo } from \"./provider\";\nexport const f: Foo = {};\n",
      "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n",
      "export const f = 1;\n",
    }},
    {"beta.ts", []string{
      "export const beta: number = 1;\n",
      "export const beta: number = \"beta\";\n",
      "export const beta: number = ;\n",
    }},
    {"gamma.ts", []string{
      "export const gamma: number = 1;\n",
      "import { beta } from \"./beta\";\nexport const gamma: number = beta;\n",
      "import { beta } from \"./beta\";\nexport const gamma: string = beta;\n",
    }},
  }

  for _, seed := range []uint64{1, 2, 3} {
    t.Run(fmt.Sprintf("seed %d", seed), func(t *testing.T) {
      root := t.TempDir()
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es2022"],"target":"es2022"},"include":["src"]}`)
      for _, f := range files {
        write(filepath.Join("src", f.name), f.variants[0])
      }
      session := newIncrementalSession(t, root)
      defer session.Close()
      assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

      random := rand.New(rand.NewPCG(seed, seed))
      var history []string
      for step := 0; step < 40; step++ {
        index := random.IntN(len(files))
        f := files[index]
        // A draw of the current variant is an unchanged save.
        variant := random.IntN(len(f.variants))
        history = append(history, fmt.Sprintf("%s#%d", f.name, variant))
        text := f.variants[variant]
        session.Apply(write(filepath.Join("src", f.name), text), text)
        label := fmt.Sprintf("seed %d step %d after %s", seed, step, strings.Join(history, " "))
        assertMatchesCold(t, root, label, session.Program(), session.Program().Diagnostics())
      }
    })
  }
}
