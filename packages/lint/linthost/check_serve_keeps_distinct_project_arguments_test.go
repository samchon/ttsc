//go:build !js || !wasm

package linthost

import (
  "bytes"
  "encoding/json"
  "testing"
)

// TestCheckServeKeepsDistinctProjectArguments verifies that lookup and release
// agree on every argument boundary.
//
// Joining arguments with a separator let an empty argument release the
// startup project and a JSON string with a NUL release another vector.
//
//  1. Ask for lookups with an omitted and an empty vector, a single empty
//     argument, and two ways to place a NUL between flag names.
//  2. Repeat the requests, release one member of each pair and verify the
//     surviving projects keep their original state.
//
// @evidence contracts/testing.md#behavioral-verification The production request handler decodes JSON and selects or releases projects. A second lookup must find the same state.
// @evidence contracts/testing.md#independent-expectations Literal vectors and the expected live count after each call establish equality without consulting the key encoder.
// @evidence contracts/testing.md#distinguishing-cases An empty vector shares startup state. An empty argument and a separator inside one argument each require separate ownership.
// @evidence contracts/testing.md#execution-ownership The unit owns the temporary startup directory and all project state. Lookup requests need no compiler process.
func TestCheckServeKeepsDistinctProjectArguments(t *testing.T) {
  root := t.TempDir()
  t.Chdir(root)
  projects := newCheckServeProjects(&subcommandOpts{cwd: root}, root)
  defer projects.close()
  ask := func(args []string, release bool, want int) {
    t.Helper()
    req := map[string]any{"lookups": !release, "release": release}
    if args != nil {
      req["project"] = args
    }
    line, err := json.Marshal(req)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil || reply.Status != 0 {
      t.Fatalf("request %s failed: %v %s", line, err, out.String())
    }
    if got := len(projects.projects); got != want {
      t.Errorf("project argument collision after %s: got %d projects, want %d", line, got, want)
    }
  }
  empty := []string{""}
  flags := []string{"--quiet", "--verbose"}
  joined := []string{"--quiet\x00--verbose"}
  ask(nil, false, 1)
  ask([]string{}, false, 1)
  ask(empty, false, 2)
  ask(flags, false, 3)
  ask(joined, false, 4)
  base, err := projects.project(nil)
  if err != nil {
    t.Fatal(err)
  }
  pair, err := projects.project(flags)
  if err != nil {
    t.Fatal(err)
  }
  ask(empty, true, 3)
  ask(joined, true, 2)
  ask(flags, false, 2)
  ask(nil, false, 2)
  if got, err := projects.project(nil); err != nil || got != base {
    t.Errorf("empty argument released the startup project: %v", err)
  }
  if got, err := projects.project(flags); err != nil || got != pair {
    t.Errorf("embedded NUL released two flags: %v", err)
  }
  ask([]string{}, true, 1)
  ask(flags, true, 0)
}
