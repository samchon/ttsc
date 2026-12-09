package driver

import (
  "fmt"
  "math/rand/v2"
  "path/filepath"
  "strings"
  "testing"
)

// TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits verifies a resident
// Session that reuses semantic diagnostics answers what a cold load answers
// after every edit of a seeded random sequence (#2011).
//
// The variants are edits `tsc --watch` answers exactly: declaration changes
// that move a signature, body edits that do not, import edges added and
// removed, syntax errors, and unchanged saves. Reuse follows upstream's own
// invalidation, so this test guards ttsc's wiring of it — the wrapper chain,
// rebuilds, unchanged saves and the per-generation answer — against a cold
// load, and reports the seed and edit history of any divergence.
//
//  1. Load a Session with IncrementalDiagnostics over a declaration provider
//     and its consumer, an importer and a plain file.
//  2. For each fixed seed, apply edits drawn from the files' variants and,
//     after every edit, compare the report and its related locations with a
//     cold load, while the Session stays on the incremental path.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with cold LoadProgram output including raw related locations and current SourceFiles.
// @evidence contracts/testing.md#independent-expectations The cold load of the same files is the oracle for every generation; the variants only choose inputs.
// @evidence contracts/testing.md#distinguishing-cases Signature-moving and body-only declaration edits, import edges added and removed (which rebuild), syntax errors and unchanged saves interleave under fixed seeds; every step asserts the Session still uses the incremental path, and every failure reports its history.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions that the test closes; no native binary starts.
func TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits(t *testing.T) {
  type file struct {
    name     string
    variants []string
  }
  files := []file{
    {"provider.ts", []string{
      "export interface Foo {\n  a: string;\n}\n",
      "export interface Foo {\n  a: string;\n  b: number;\n}\n",
      "export interface Foo {\n  a: number;\n}\n",
      "export interface Foo {\n  a: string\n",
    }},
    {"consumer.ts", []string{
      "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n",
      "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\", b: 1 };\n",
      "export const f = 1;\n",
    }},
    {"beta.ts", []string{
      "export const beta: number = 1;\n",
      "export const beta: number = 2;\n",
      "export const beta: string = \"beta\";\n",
      "export const beta: number = ;\n",
    }},
    {"gamma.ts", []string{
      "export const gamma: number = 1;\n",
      "import { beta } from \"./beta\";\nexport const gamma: number = beta;\n",
      "import { beta } from \"./beta\";\nexport const gamma: string = beta;\n",
    }},
  }

  for _, seed := range []uint64{1, 2, 3, 4, 5} {
    t.Run(fmt.Sprintf("seed %d", seed), func(t *testing.T) {
      root := t.TempDir()
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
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
        history = append(history, fmt.Sprintf("%s#%d", f.name, variant))
        text := f.variants[variant]
        session.Apply(write(filepath.Join("src", f.name), text), text)
        // A lookup that ran a linked hook would withdraw reuse for good and
        // leave every later step on the plain path.
        if !session.Program().IncrementalDiagnostics() {
          t.Fatalf("step %d left the incremental diagnostic path", step)
        }
        label := fmt.Sprintf("seed %d step %d after %s", seed, step, strings.Join(history, " "))
        assertMatchesCold(t, root, label, session.Program(), session.Program().Diagnostics())
      }
    })
  }
}
