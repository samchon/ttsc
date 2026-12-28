package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "io/fs"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestDumpRefusesAProjectItCannotDescribe verifies the dump command prints
// nothing but a complete graph.
//
// A dump is read later by tools that never saw the project. A partial one, or
// one that hides a config or an artifact set it could not read, looks correct
// to them.
//
//  1. Dump a project from its own folder, without naming the folder. Dump one
//     whose reference is malformed. The compiler reads such a reference as far as
//     it can and reports it, so require the graph, the report and both configs.
//  2. Dump under an absent config, a malformed one, one with an option that the
//     compiler refuses and one whose reference is absent, and with malformed
//     artifacts. Require 1, an empty stdout and the cause.
//  3. Remove the config, and then a source, between the load and the evidence.
//     The first is an error. The second leaves the source without a disk digest.
//  4. Refuse the output.
//
// @evidence contracts/testing.md#behavioral-verification The real command runs over real projects; its exit code and both streams are read. The evidence step runs over a real Program whose files left.
// @evidence contracts/testing.md#independent-expectations The exit code 1, the empty stdout and the named file follow from the command's rule that stdout is a whole JSON document. TypeScript 6306 is the compiler's report on a referenced project that is not composite.
// @evidence contracts/testing.md#distinguishing-cases The configs fail in the load, in its answer and in the walk of the references. A malformed reference can be read and is described, while an absent one cannot. A removed config takes the universe away, and a removed source only its disk evidence.
// @evidence contracts/testing.md#execution-ownership The command runs in this process over a temporary folder. The refused output is a writer of the test, and no Git command runs.
func TestDumpRefusesAProjectItCannotDescribe(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "src", "index.ts")
  options := `"compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs" }, "include": ["src"]`
  config := filepath.Join(root, "tsconfig.json")
  writeGraphFile(t, config, `{ `+options+` }`)
  writeGraphFile(t, filepath.Join(root, "malformed.json"), "{ malformed")
  writeGraphFile(t, filepath.Join(root, "refused.json"), `{ "compilerOptions": { "nope": true }, "include": ["src"] }`)
  writeGraphFile(t, filepath.Join(root, "to-lost.json"), `{ `+options+`, "references": [{ "path": "./lost" }] }`)
  writeGraphFile(t, filepath.Join(root, "to-malformed.json"), `{ `+options+`, "references": [{ "path": "./malformed.json" }] }`)
  writeGraphFile(t, source, "export class Described {}\n")
  dump := func(args ...string) (int, string, string) {
    var output, diagnostics bytes.Buffer
    c := command{stdout: &output, stderr: &diagnostics, getwd: func() (string, error) { return root, nil }}
    code := c.runDump(args, noGit)
    return code, output.String(), diagnostics.String()
  }

  if code, output, diagnostics := dump(); code != 0 || !strings.Contains(output, "#Described:class") {
    t.Fatalf("a dump from the project's folder exited with %d: %s", code, diagnostics)
  }
  code, output, reason := dump("--tsconfig", "to-malformed.json")
  var described graph.Dump
  if err := json.Unmarshal([]byte(output), &described); code != 0 || err != nil {
    t.Fatalf("a dump over a malformed reference exited with %d and %q: %v", code, reason, err)
  }
  if found := described.Diagnostics; len(found) != 1 || found[0].Code != 6306 || found[0].File != "to-malformed.json" {
    t.Errorf("a malformed reference is reported as %+v", found)
  }
  configs := []string{}
  for _, config := range described.Provenance.Universe.Configs {
    configs = append(configs, config.File)
  }
  if !slices.Equal(configs, []string{"malformed.json", "to-malformed.json"}) || !hasDumpNode(described, "Described") {
    t.Errorf("a malformed reference left the configs %q and the nodes %+v", configs, described.Nodes)
  }
  for _, row := range []struct {
    name string
    args []string
    want string
    // cause is what the message must name too.
    cause string
  }{
    {"an absent config", []string{"--tsconfig", "absent.json"}, "ttscgraph: could not load ", "absent.json"},
    {"a malformed config", []string{"--tsconfig", "malformed.json"}, "ttscgraph: could not load ", "malformed.json"},
    {"a refused config", []string{"--tsconfig", "refused.json"}, "ttscgraph: could not load ", "Unknown compiler option 'nope'"},
    {"an absent reference", []string{"--tsconfig", "to-lost.json"}, "ttscgraph: ", "lost/tsconfig.json"},
    {"malformed artifacts", []string{"--artifacts", filepath.Join(root, "malformed.json")}, "ttscgraph: could not read the published artifacts: ", ""},
  } {
    if code, output, diagnostics := dump(row.args...); code != 1 || output != "" || !strings.HasPrefix(diagnostics, row.want) || !strings.Contains(filepath.ToSlash(diagnostics), row.cause) {
      t.Errorf("%s ended with %d, %q and %q, want 1, nothing and %q naming %q", row.name, code, output, diagnostics, row.want, row.cause)
    }
  }

  load := func() *driver.Program {
    t.Helper()
    program, _, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
    if err != nil || program == nil {
      t.Fatalf("the project did not load: %v", err)
    }
    t.Cleanup(func() { _ = program.Close() })
    return program
  }
  program := load()
  if err := os.Remove(source); err != nil {
    t.Fatal(err)
  }
  prepared, err := prepareDump(program, newDiskWitness(root), root, "tsconfig.json", "")
  if err != nil {
    t.Fatal(err)
  }
  digests := 0
  for _, digest := range prepared.origin.Provenance.Sources {
    if strings.HasSuffix(digest.File, "/src/index.ts") {
      digests++
      if digest.Checker == "" || digest.Disk != "" {
        t.Errorf("a removed source has the evidence %+v", digest)
      }
    }
  }
  if digests != 1 {
    t.Errorf("a removed source is in the evidence %d times", digests)
  }
  var diagnostics bytes.Buffer
  if code := (command{stdout: rejectedServeWriter{}, stderr: &diagnostics}).encodeDump(prepared, nil); code != 1 || !strings.HasPrefix(diagnostics.String(), "ttscgraph: ") {
    t.Errorf("a refused output ended with %d and %q", code, diagnostics.String())
  }

  writeGraphFile(t, source, "export class Described {}\n")
  program = load()
  if err := os.Remove(config); err != nil {
    t.Fatal(err)
  }
  if _, err := prepareDump(program, newDiskWitness(root), root, "tsconfig.json", ""); !errors.Is(err, fs.ErrNotExist) {
    t.Errorf("a removed config gave %v", err)
  }
}
