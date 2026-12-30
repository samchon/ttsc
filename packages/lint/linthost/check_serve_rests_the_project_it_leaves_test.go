package linthost

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckServeRestsTheProjectItLeaves verifies that a process serving several
// projects keeps the checkers of one finished check only, and that a project
// which gave them up loses no other result (#3640).
//
// A checker belongs to a Program and holds every type its check resolved. Each
// project kept the Program of its last check, so a workspace watch held one full
// set of types per project.
//
//  1. Check alpha twice. The Program of the first check still answers.
//  2. Check beta. Alpha must hold another Program over the same files, and no
//     standalone checker.
//  3. Check alpha again without a change: no file is checked and no rule runs.
//  4. Leave alpha before each of two edits, where a changed body checks and lints
//     its own file and a changed type also reaches the importer, as an error.
//     Release alpha as the latest project, then check beta.
//
// @evidence contracts/testing.md#behavioral-verification The request handler of the process answers every line. The Program each project holds, the counted checks, the recorded rule runs and the statuses are read after its answers.
// @evidence contracts/testing.md#independent-expectations One project can be checked at a time, so one set of checkers suffices. The import graph of the fixture names the files that an edit reaches, and a string is no number.
// @evidence contracts/testing.md#distinguishing-cases A process that stays with one project keeps its Program. Leaving a project replaces it. A body edit separates kept comparisons from a state that only starts over, and a type edit separates them from one that misses a change.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary workspace. Program identity decides, so no collection is awaited and no process starts.
func TestCheckServeRestsTheProjectItLeaves(t *testing.T) {
  root := t.TempDir()
  t.Chdir(root)
  alpha, beta := filepath.Join(root, "alpha"), filepath.Join(root, "beta")
  value := filepath.Join(alpha, "value.ts")
  for path, text := range map[string]string{
    value:                              "export function value(): number { return 1; }\n",
    filepath.Join(alpha, "reader.ts"):  "import { value } from \"./value\";\nexport const read: number = value();\n",
    filepath.Join(alpha, "neither.ts"): "export const neither: number = 1;\n",
    filepath.Join(beta, "value.ts"):    "export const value: number = 1;\n",
  } {
    writeFile(t, path, text)
  }
  for _, directory := range []string{alpha, beta} {
    writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"compilerOptions":{"strict":true,"noEmit":true,"skipDefaultLibCheck":true,"lib":["ES2022"],"module":"ESNext","moduleResolution":"Bundler","types":[]},"include":["*.ts"]}`)
    writeFile(t, filepath.Join(directory, "lint.config.json"), `{"rules":{"`+recordedTypeRuleName+`":"error"}}`)
  }
  argv := func(directory string) []string {
    return []string{"--cwd", directory, "--plugins-json", lintManifest(t)}
  }
  base, err := parseFixtureFlags("check-serve", argv(alpha), nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  projects := newCheckServeProjects(base, root)
  defer projects.close()
  recorder := recordTypeRule(t, alpha)

  request := func(req serveCheckRequest) serveCheckResponse {
    t.Helper()
    line, err := json.Marshal(req)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    return reply
  }
  // check requires the status, the number of checked files and, for alpha, the
  // files its type-aware rule ran on.
  check := func(label, directory string, status, checked int, linted []string, changed ...string) {
    t.Helper()
    reply := request(serveCheckRequest{Project: argv(directory), Complete: true, Changed: changed})
    if ran := recorder.take(); reply.Status != status || reply.Telemetry.CheckedFiles != checked && checked >= 0 || !slices.Equal(ran, linted) {
      t.Fatalf("%s: status %d with %d files checked and the rule on %v, want %d, %d and %v\n%s", label, reply.Status, reply.Telemetry.CheckedFiles, ran, status, checked, linted, reply.Stderr)
    }
  }

  // -1 stands for the files of the default library too.
  check("first check", alpha, 0, -1, []string{"neither.ts", "reader.ts", "value.ts"})
  held := projects.projects[checkServeProjectKey(argv(alpha))].state
  checked := held.program.tsProgram
  check("same project again", alpha, 0, 0, nil)
  if held.program.tsProgram != checked {
    t.Fatal("a process that stays with one project replaced its Program")
  }
  if held.program.ruleChecker() == nil {
    t.Fatal("missing standalone checker")
  }

  check("other project", beta, 0, -1, nil)
  if held.program.tsProgram == checked {
    t.Fatal("the project that was left kept the Program of its check")
  }
  if held.program.checker != nil {
    t.Fatal("the project that was left kept its standalone checker")
  }
  if !slices.Equal(held.program.tsProgram.SourceFiles(), checked.SourceFiles()) {
    t.Fatal("the rested Program holds other files")
  }
  check("unchanged after rest", alpha, 0, 0, nil)

  check("other project", beta, 0, 0, nil)
  writeFile(t, value, "export function value(): number { return 2; }\n")
  check("changed body", alpha, 0, 1, []string{"value.ts"}, value)

  check("other project", beta, 0, 0, nil)
  writeFile(t, value, "export function value(): string { return \"2\"; }\n")
  check("changed type", alpha, 2, 2, []string{"reader.ts", "value.ts"}, value)

  if reply := request(serveCheckRequest{Project: argv(alpha), Release: true}); reply.Status != 0 {
    t.Fatalf("release failed: %#v", reply)
  }
  check("after a release", beta, 0, 0, nil)
}
