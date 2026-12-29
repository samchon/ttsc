package childprocess

import (
  "errors"
  "fmt"
  "os/exec"
  "strings"
  "testing"
  "time"
)

// TestAProgramEndsWithoutItsDescendants verifies that a started program bounds
// the wait for streams which a descendant keeps open, and ends by its own status.
//
// A config file that started a daemon held the check open for as long as the
// daemon lived, although the config had already been evaluated.
//
//  1. Start a command in each way, once without a bound and once with one of its
//     caller, and require the bound that os/exec receives and its error.
//  2. Pass on each end that os/exec reports, and require a success only for a
//     program that ended well.
//  3. Let a buffer refuse a stream of such a program, and require its refusal.
//
// @evidence contracts/testing.md#behavioral-verification Run, Output and LimitWait prepare real commands, and the bound is read from the command that os/exec received.
// @evidence contracts/testing.md#independent-expectations The documentation of os/exec states that ErrWaitDelay stands for a status 0, and the bounds are authored literals.
// @evidence contracts/testing.md#distinguishing-cases A command without a bound stands beside one with a longer bound, and the one successful error beside a failure, a wrapped one and none. A refused stream stands beside a cut and a whole one.
// @evidence contracts/testing.md#execution-ownership Each command carries an error that os/exec returns before it starts anything. How os/exec keeps the bound is its own guarantee.
func TestAProgramEndsWithoutItsDescendants(t *testing.T) {
  absent := errors.New("no such program")
  for name, start := range map[string]func(*exec.Cmd) error{
    "Run":    Run,
    "Output": func(command *exec.Cmd) error { _, err := Output(command); return err },
    "LimitWait": func(command *exec.Cmd) error {
      LimitWait(command)
      return command.Start()
    },
  } {
    for bound, want := range map[time.Duration]time.Duration{0: time.Second, time.Minute: time.Minute} {
      command := &exec.Cmd{Path: "absent", Err: absent, WaitDelay: bound}
      if err := start(command); err != absent {
        t.Errorf("%s returned %v for a program that does not exist", name, err)
      }
      if command.WaitDelay != want {
        t.Errorf("%s waits %v with a bound of %v, want %v", name, command.WaitDelay, bound, want)
      }
    }
  }

  failure := errors.New("exit status 1")
  for _, row := range []struct{ reported, want error }{
    {nil, nil},
    {exec.ErrWaitDelay, nil},
    {fmt.Errorf("evaluate: %w", exec.ErrWaitDelay), nil},
    {failure, failure},
  } {
    if got := ended(&exec.Cmd{}, row.reported); got != row.want {
      t.Errorf("a program that ended with %v answers %v, want %v", row.reported, got, row.want)
    }
  }

  refusal := errors.New("too large")
  for _, row := range []struct {
    name    string
    text    string
    refusal error
    want    error
  }{
    {"a whole stream", "four", refusal, nil},
    {"a refused stream", "fives", refusal, refusal},
    {"a cut stream", "fives", nil, nil},
  } {
    for _, stream := range []string{"output", "error"} {
      buffer := &Buffer{Limit: 4, Refusal: row.refusal}
      _, _ = buffer.Write([]byte(row.text))
      command := &exec.Cmd{Stdout: &strings.Builder{}, Stderr: buffer}
      if stream == "output" {
        command.Stdout, command.Stderr = command.Stderr, command.Stdout
      }
      if got := ended(command, exec.ErrWaitDelay); got != row.want {
        t.Errorf("%s on the standard %s answers %v, want %v", row.name, stream, got, row.want)
      }
    }
  }
}
