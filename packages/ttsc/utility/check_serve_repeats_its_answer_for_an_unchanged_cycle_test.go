package utility

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeRepeatsItsAnswerForAnUnchangedCycle verifies a resident check
// answers a cycle without source changes exactly as it answered the one
// before, and as a cold check does, when the project has a global diagnostic
// (#2011).
//
// A watch cycle can carry no source change, for example after a plugin or
// project input moved. Asked again for the same Program, upstream skips the
// semantic stage once its checking has found a global diagnostic such as a
// missing global type, so the answer kept that one error and dropped every
// other.
//
//  1. Check a project whose `using` declaration needs a type the selected lib
//     lacks, beside an ordinary type error.
//  2. Send two requests without changes: each answer equals a cold check, and
//     both still report the ordinary error.
//
// @evidence contracts/testing.md#behavioral-verification Real checkServeState cycles answer requests and are compared with a cold RunCheckWithIO of the same files.
// @evidence contracts/testing.md#independent-expectations The cold check is the oracle; TS2318 follows from the selected lib and TS2322 from the authored assignment.
// @evidence contracts/testing.md#distinguishing-cases The second, unchanged cycle is the one upstream would answer without its semantic stage; a lost TS2322 there fails both the code check and the cold comparison.
// @evidence contracts/testing.md#execution-ownership Drives checkServeState in the Go test process against a temporary project; no daemon process or built binary starts.
func TestCheckServeRepeatsItsAnswerForAnUnchangedCycle(t *testing.T) {
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"strict":true,"noEmit":true,"skipLibCheck":true,"types":[],"lib":["es2022"],"target":"es2022"},"include":["src"]}`)
  writeCheckServeFile(t, filepath.Join(root, "src", "alpha.ts"),
    "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\n")
  writeCheckServeFile(t, filepath.Join(root, "src", "beta.ts"), "export const beta: number = \"beta\";\n")
  args := []string{"--cwd", root}
  base, ok := parseHostOptions("check-serve", args, nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  state := &checkServeState{base: base}
  defer state.close()

  for index := 0; index < 2; index++ {
    answer := serveCheckLine(t, state, checkServeRequest{})
    if !strings.Contains(answer.Stderr, "TS2318") || !strings.Contains(answer.Stderr, "TS2322") {
      t.Fatalf("cycle %d must report the global and the ordinary error: %q", index, answer.Stderr)
    }
    assertColdCheck(t, args, answer)
  }
}
