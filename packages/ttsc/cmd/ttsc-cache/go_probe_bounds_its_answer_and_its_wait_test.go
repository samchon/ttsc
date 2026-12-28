package main

import (
  "errors"
  "io"
  "os/exec"
  "strings"
  "testing"
  "time"
)

// TestGoProbeBoundsItsAnswerAndItsWait verifies what a probe of the Go
// executable accepts and how long it outlasts that program.
//
// The deadline of a probe ended the program alone. A process that the program
// left behind could hold the output open, and the release tool with it.
//
//  1. Probe with a command that cannot start, and require its error and arguments.
//  2. Require the bound that os/exec received for the streams.
//  3. Fill both streams to their limits, and require a refusal of the next byte.
//
// @evidence contracts/testing.md#behavioral-verification The production probe prepares and runs the command, whose bound and streams are read afterwards.
// @evidence contracts/testing.md#independent-expectations The limits, the bound and the message are literals.
// @evidence contracts/testing.md#distinguishing-cases The two streams have different limits, and one byte divides an accepted answer from a refused one.
// @evidence contracts/testing.md#execution-ownership The command carries an error that os/exec returns before it starts anything.
func TestGoProbeBoundsItsAnswerAndItsWait(t *testing.T) {
  absent := errors.New("no such program")
  command := &exec.Cmd{Path: "go", Args: []string{"go", "tool", "vet"}, Err: absent}
  output, err := goProbe(command)
  if output != nil || !errors.Is(err, absent) || err.Error() != "stock Go probe tool vet failed: no such program ()" {
    t.Errorf("a program that cannot start answered %q with %v", output, err)
  }
  if command.WaitDelay != time.Second {
    t.Errorf("a probe that has ended is waited for %v, want one second", command.WaitDelay)
  }
  for name, stream := range map[string]struct {
    writer io.Writer
    limit  int
  }{
    "output": {command.Stdout, 64 << 10},
    "error":  {command.Stderr, 16 << 10},
  } {
    if _, err := io.WriteString(stream.writer, strings.Repeat("a", stream.limit)); err != nil {
      t.Errorf("the standard %s refused %d bytes: %v", name, stream.limit, err)
    }
    if _, err := io.WriteString(stream.writer, "a"); err == nil || !strings.Contains(err.Error(), "too large") {
      t.Errorf("the standard %s took more than %d bytes: %v", name, stream.limit, err)
    }
  }
}
