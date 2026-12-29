package sourceprocess

import (
  "errors"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "testing"
)

// TestHelperRequestHoldsNoEnvironment verifies that no value of a variable gets
// into the file that the owner of a Windows command leaves for its helper.
//
// The file stays on the disk after a kill, and the environment of a build can
// hold a token. The target must still get the variable (#3916).
//
//  1. Write a request with a variable, and search every file of the folder for
//     its name and its value.
//  2. Require the owner to keep the environment, since it starts the helper with
//     it.
//  3. Run the helper on that folder with the variable in its own environment, and
//     require the target to get this environment and the rest of the request.
//  4. Write into a folder that does not exist.
//
// @evidence contracts/testing.md#behavioral-verification The real writer and the real helper meet at the file on the disk. The start of the target is an authored function that sees what the helper hands over.
// @evidence contracts/testing.md#independent-expectations The variable and every member of the request are literals.
// @evidence contracts/testing.md#distinguishing-cases A helper that reads the environment from the file gives the target none, and a writer that keeps it leaves the value on the disk.
// @evidence contracts/testing.md#execution-ownership In-package Go unit for every system over a temporary folder; it starts no process.
func TestHelperRequestHoldsNoEnvironment(t *testing.T) {
  const name, value = "TTSC_UNIT_TOKEN", "a-value-that-no-file-may-hold"
  dir, argv0 := t.TempDir(), "name"
  req := request{
    Version: 1, Command: "tool", Argv0: &argv0, Args: []string{"a b", ""}, Cwd: "/work",
    Env: map[string]string{name: value}, WindowsVerbatimArguments: true, TimeoutMs: 5,
  }
  if err := writeRequest(dir, req); err != nil {
    t.Fatal(err)
  }
  if !reflect.DeepEqual(req.Env, map[string]string{name: value}) {
    t.Errorf("the owner is left with the environment %q", req.Env)
  }

  t.Setenv(name, value)
  want := req
  want.Env = nil
  refused, starts := errors.New("refused"), 0
  exit := ownTarget([]string{"job", dir}, strings.NewReader(string([]byte{jobStart, jobRun})), io.Discard, targetSystem{
    join: func(string) error { return nil },
    start: func(got request, environment []string, _ *os.File) (*suspendedTarget, error) {
      starts++
      if !reflect.DeepEqual(got, want) {
        t.Errorf("the helper read %+v, want %+v", got, want)
      }
      if !slices.Contains(environment, name+"="+value) || !slices.Equal(environment, os.Environ()) {
        t.Errorf("the target gets another environment than the helper has")
      }
      return nil, refused
    },
  })
  if exit != 0 || starts != 1 {
    t.Errorf("the helper ended with %d after %d starts", exit, starts)
  }

  entries, err := os.ReadDir(dir)
  if err != nil {
    t.Fatal(err)
  }
  var names []string
  for _, entry := range entries {
    names = append(names, entry.Name())
    data, err := os.ReadFile(filepath.Join(dir, entry.Name()))
    if err != nil {
      t.Fatal(err)
    }
    if text := string(data); strings.Contains(text, name) || strings.Contains(text, value) {
      t.Errorf("%s holds the variable: %s", entry.Name(), text)
    }
  }
  if !slices.Equal(names, []string{"ready", "request.json", "result.json"}) {
    t.Errorf("the folder holds %q", names)
  }

  if err := writeRequest(filepath.Join(dir, "missing"), req); !os.IsNotExist(err) {
    t.Errorf("a missing folder: %v", err)
  }
}
