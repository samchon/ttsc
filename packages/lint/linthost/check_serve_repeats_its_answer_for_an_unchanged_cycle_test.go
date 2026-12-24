package linthost

import (
  "bytes"
  "path/filepath"
  "strings"
  "testing"
)

// TestCheckServeRepeatsItsAnswerForAnUnchangedCycle verifies the resident lint
// host answers a cycle without source changes exactly as it answered the one
// before, and as a cold check does, when the project has a global diagnostic
// (#2011).
//
// Asked again for the same Program, upstream skips the semantic stage once its
// checking has found a global diagnostic such as a missing global type, so a
// cycle carrying no source change, as after a plugin or project input moved,
// kept that one error and dropped every other.
//
//  1. Check a project whose `using` declaration needs a type the selected lib
//     lacks, beside an ordinary type error.
//  2. Run two cycles without changes: each answer equals a cold check, and both
//     still report the ordinary error.
//
// @evidence contracts/testing.md#behavioral-verification Real residentCheckState cycles answer and are compared with a cold RunCheckWithIO of the same files.
// @evidence contracts/testing.md#independent-expectations The cold check is the oracle; TS2318 follows from the selected lib and TS2322 from the authored assignment.
// @evidence contracts/testing.md#distinguishing-cases The second, unchanged cycle is the one upstream would answer without its semantic stage; a lost TS2322 there fails both the code check and the cold comparison.
// @evidence contracts/testing.md#execution-ownership In-package Go unit drives the resident state in the test process over a temporary project; no binary starts.
func TestCheckServeRepeatsItsAnswerForAnUnchangedCycle(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\nexport const beta: number = \"beta\";\n")
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","module":"commonjs","strict":true,"lib":["es2022"],"types":[]},"files":["src/main.ts"]}`+"\n")
  seedLintRules(t, root, map[string]string{})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  base, err := parseSubcommandFlagsWithIO("check-serve", args, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  state := &residentCheckState{}
  defer state.close()

  var cold bytes.Buffer
  coldStatus := RunCheckWithIO(args, &bytes.Buffer{}, &cold)
  for index := 0; index < 2; index++ {
    answer := state.run(base, state.apply(serveCheckRequest{}))
    if !strings.Contains(answer.Stderr, "TS2318") || !strings.Contains(answer.Stderr, "TS2322") {
      t.Fatalf("cycle %d must report the global and the ordinary error: %q", index, answer.Stderr)
    }
    if answer.Status != coldStatus || answer.Stderr != cold.String() {
      t.Fatalf("cycle %d differs from a cold check\nresident=(%d,%q)\ncold=(%d,%q)", index, answer.Status, answer.Stderr, coldStatus, cold.String())
    }
  }
}
