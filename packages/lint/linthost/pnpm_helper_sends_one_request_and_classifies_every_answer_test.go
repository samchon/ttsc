//go:build !js || !wasm

package linthost

import (
  "encoding/json"
  "errors"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestPnpmHelperSendsOneRequestAndClassifiesEveryAnswer verifies the contract
// between the host and the Node program that lists a pnpm workspace's packages.
//
// The list decides which project owns a source file. An answer that is taken
// for an empty workspace would apply one project's rules to another's files, so
// everything but a complete list or an explicit null has to fail the check.
//
//  1. Capture the command and require Node, the helper, the root and the
//     manifest bytes the host already observed.
//  2. Decode a complete answer into packages, aliases and observations.
//  3. Give every other class of answer and require null or the exact failure.
//  4. Execute a command that cannot start. Require its error, and the bound of
//     the wait for streams that a process left behind by the helper keeps open.
//
// @evidence contracts/testing.md#behavioral-verification Runs the production request up to the process start, then indexes the answer as a check does.
// @evidence contracts/testing.md#independent-expectations The literal JSON has the shape pnpm-workspace.cjs prints, with an authored root and packages.
// @evidence contracts/testing.md#distinguishing-cases null contrasts with an empty object and an empty list of packages. A status with stderr, one without and a start that failed keep their own text, and truncated and foreign output fail to decode.
// @evidence contracts/testing.md#execution-ownership The process is a supplied function, so the case starts none. The matching itself belongs to test_runtime_workspace_ownership_matches_pnpm_packages.
func TestPnpmHelperSendsOneRequestAndClassifiesEveryAnswer(t *testing.T) {
  root := filepath.Join(t.TempDir(), "workspace")
  manifest := []byte("packages:\n  - \"packages/*\"\n")
  const helper = "pnpm-workspace.cjs"
  ask := func(answer string, failure error) (*pnpmPackageDiscovery, *exec.Cmd, error) {
    var command *exec.Cmd
    result, err := runPnpmWorkspaceHelper(helper, root, manifest, func(cmd *exec.Cmd) ([]byte, error) {
      command = cmd
      return []byte(answer), failure
    })
    return result, command, err
  }

  for _, node := range []struct{ pinned, want string }{{"", "node"}, {"pinned-node", "pinned-node"}} {
    t.Setenv("TTSC_NODE_BINARY", node.pinned)
    _, command, _ := ask("null", nil)
    if want := []string{node.want, helper, root}; !slices.Equal(command.Args, want) || command.Dir != "" || command.Env != nil {
      t.Errorf("the helper runs %q in %q, want %q", command.Args, command.Dir, want)
    }
    if input, err := io.ReadAll(command.Stdin); err != nil || string(input) != string(manifest) {
      t.Errorf("the helper reads %q (%v)", input, err)
    }
  }

  parent := filepath.Join(root, "packages")
  first, linked, empty := filepath.Join(parent, "first"), filepath.Join(parent, "linked"), filepath.Join(parent, "empty")
  target := filepath.Join(filepath.Dir(root), "target")
  names := []string{"package.json", "package.json5", "package.yaml"}
  complete, err := json.Marshal(map[string]any{
    "manifestNames": names,
    "leavesRoot":    false,
    "inputs": map[string]any{
      "entries": map[string]string{parent: "entries:0"},
      "candidates": map[string]any{
        first:  map[string]string{"manifest": "package.json", "physical": first},
        linked: map[string]string{"manifest": "package.yaml", "physical": target},
        empty:  map[string]string{},
      },
    },
    "packages": []map[string]string{
      {"directory": first, "physical": first},
      {"directory": linked, "physical": target},
    },
  })
  if err != nil {
    t.Fatal(err)
  }
  result, _, err := ask(string(complete), nil)
  if err != nil {
    t.Fatal(err)
  }
  membership := result.index(root)
  if !slices.Equal(membership.manifestNames, names) || !membership.outsideMembers ||
    !slices.Equal(membership.members[first], []string{first}) ||
    !slices.Equal(membership.members[target], []string{linked}) ||
    len(membership.members) != 2 || membership.aliases[linked] != target || membership.targets[linked] != target {
    t.Errorf("the answer is indexed as %+v", membership)
  }
  for location, want := range map[string]string{
    parent:                                "entries:0",
    filepath.Join(first, "package.json"):  "file",
    filepath.Join(target, "package.yaml"): "file",
    filepath.Join(empty, "package.json"):  "missing",
    filepath.Join(empty, "package.json5"): "missing",
    filepath.Join(empty, "package.yaml"):  "missing",
  } {
    if got := membership.observations[location]; got != want {
      t.Errorf("%s is observed as %q, want %q", location, got, want)
    }
  }

  status := &exec.ExitError{ProcessState: &os.ProcessState{}}
  spoken := &exec.ExitError{ProcessState: &os.ProcessState{}, Stderr: []byte("Cannot find module 'yaml'\n")}
  missing := errors.New("executable file not found")
  for name, answer := range map[string]struct {
    text    string
    failure error
    // want is part of the failure, or empty for no membership.
    want string
  }{
    "no workspace":         {"null", nil, ""},
    "a silent status":      {string(complete), status, "discover pnpm packages: " + status.Error()},
    "a status with stderr": {"", spoken, "Cannot find module 'yaml'"},
    "no Node":              {"", missing, missing.Error()},
    "no output":            {"", nil, "decode pnpm package discovery"},
    "a truncated answer":   {string(complete[:len(complete)-1]), nil, "decode pnpm package discovery"},
    "foreign output":       {"warning\n" + string(complete), nil, "decode pnpm package discovery"},
    "another shape":        {`{"packages":{}}`, nil, "decode pnpm package discovery"},
    "an empty object":      {"{}", nil, "names no package manifest"},
  } {
    result, _, err := ask(answer.text, answer.failure)
    if result != nil {
      t.Errorf("%s supplied %+v", name, result)
    }
    if (answer.want == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), answer.want)) {
      t.Errorf("%s: failure %v, want %q", name, err, answer.want)
    }
    if answer.failure != nil && !errors.Is(err, answer.failure) {
      t.Errorf("%s: the cause is lost from %v", name, err)
    }
  }
  if result, _, err := ask(`{"manifestNames":["package.json"],"packages":[]}`, nil); err != nil || result == nil || len(result.index(root).members) != 0 {
    t.Errorf("a workspace without packages is %+v (%v)", result, err)
  }

  command := &exec.Cmd{Path: "absent", Err: missing}
  if _, err := pnpmHelperOutput(command); !errors.Is(err, missing) || command.WaitDelay <= 0 {
    t.Errorf("the helper runs with the bound %s and fails with %v, want a bound and %v", command.WaitDelay, err, missing)
  }
}
