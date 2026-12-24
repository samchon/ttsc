package compiler

import (
  "bytes"
  "errors"
  "io"
  "os/exec"
  "path/filepath"
  "reflect"
  "strings"
  "testing"
  "time"
)

// TestContentMapperProcessFollowsTheTscCommand verifies what a content mapper's
// process is started with and how its end is read.
//
// Tests of mapped projects answer the protocol in their own process, so this is
// the only place that sees the command itself.
//
//  1. Require the declared command, the package directory, the log and the
//     bounded wait, and separate streams for reading and writing.
//  2. Refuse an empty command and a directory that does not exist before
//     anything runs.
//  3. Read every way the killed process can end, and the exit code before it
//     was reaped.
//
// @evidence contracts/testing.md#behavioral-verification The functions that spawnContentMapper is made of are called directly with authored values.
// @evidence contracts/testing.md#independent-expectations The expected command and the ignored endings are those of the tsc command.
// @evidence contracts/testing.md#distinguishing-cases A kill and a held output are not errors; any other failure of the wait is.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestContentMapperProcessFollowsTheTscCommand(t *testing.T) {
  directory := t.TempDir()
  var log bytes.Buffer
  cmd := contentMapperCommand([]string{"mapper", "--stdio", "a b"}, directory, &log)
  if !reflect.DeepEqual(cmd.Args, []string{"mapper", "--stdio", "a b"}) || cmd.Dir != directory || cmd.Stderr != io.Writer(&log) || cmd.WaitDelay != time.Second || cmd.Env != nil {
    t.Fatalf("command = %q in %q", cmd.Args, cmd.Dir)
  }

  for _, refused := range []struct {
    command   []string
    directory string
  }{{nil, directory}, {[]string{filepath.Join(directory, "mapper")}, filepath.Join(directory, "missing")}} {
    if process, err := spawnContentMapper(refused.command, refused.directory, io.Discard); err == nil || process != nil {
      t.Fatalf("command %q in %q was started", refused.command, refused.directory)
    }
  }

  broken := errors.New("wait refused")
  for _, end := range []struct{ err, want error }{
    {nil, nil},
    {&exec.ExitError{}, nil},
    {exec.ErrWaitDelay, nil},
    {broken, broken},
  } {
    // The mapper is killed before it is waited for, whatever refuses on the way.
    var steps []string
    step := func(name string, err error) func() error {
      return func() error {
        steps = append(steps, name)
        return err
      }
    }
    got := endContentMapper(closing(step("input", broken)), step("kill", broken), step("wait", end.err))
    if got != end.want || !reflect.DeepEqual(steps, []string{"input", "kill", "wait"}) {
      t.Fatalf("the end %v closes with %v after %q, want %v", end.err, got, steps, end.want)
    }
  }

  reader, writer := io.Pipe()
  process := &contentMapperProcess{cmd: cmd, stdin: writer, stdout: strings.NewReader("answer")}
  if code, exited := process.ExitCode(); exited || code != 0 {
    t.Fatalf("a running mapper reports exit %d", code)
  }
  received := make(chan string, 1)
  go func() {
    request := make([]byte, 7)
    _, _ = io.ReadFull(reader, request)
    received <- string(request)
  }()
  if _, err := process.Write([]byte("request")); err != nil {
    t.Fatal(err)
  }
  answer, err := io.ReadAll(process)
  if err != nil || string(answer) != "answer" || <-received != "request" {
    t.Fatalf("the streams carried %q, %v", answer, err)
  }
}

type closing func() error

func (c closing) Close() error { return c() }
