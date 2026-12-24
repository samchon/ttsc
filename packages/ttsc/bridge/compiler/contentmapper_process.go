package compiler

import (
  "errors"
  "io"
  "os/exec"
  "time"
)

// contentMapperStarter opens the connection to one mapper: command is what the
// mapper package declares, dir its directory, and stderr receives its messages.
type contentMapperStarter = func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error)

// StartMappersWith makes start open the connection to each content mapper that
// this value starts from now on, in place of the process a mapper package
// declares. Its host answers the mapper protocol itself, so it calls this
// before a Program reads a mapped file. A nil value has no mapper to start.
//
// @evidence contracts/common.md#principled-implementation The compiler receives one spawner per mapper host; this value holds which function that spawner calls.
// @evidence contracts/common.md#clear-and-simple-design One field owned by the value selects between a process and the caller's connection.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The mapper protocol, its permission and its errors stay the compiler's.
// @evidence contracts/common.md#meaningful-documentation Native prose states when to call this, what start receives and the nil value.
// @evidence contracts/portability.md#os-neutral-implementation The function receives the resolved package directory; no path or process operation happens here.
// @evidenceExclude contracts/performance.md#efficient-algorithms One field assignment chooses no algorithm.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The assignment computes nothing that a later call could share.
// @evidence contracts/performance.md#bound-retention-and-release-resources The value retains start for its own lifetime; Close closes each connection start returned.
func (h *ProjectHosts) StartMappersWith(start func(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error)) {
  if h != nil {
    h.start = start
  }
}

// startMapper is the spawner of the value's mapper host.
func (h *ProjectHosts) startMapper(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
  return h.start(command, dir, stderr)
}

// spawnContentMapper starts one content-mapper process, the way the tsc
// command does: command runs in dir, the mapper package's directory, with its
// stderr written to stderr. The returned value reads the process's stdout and
// writes its stdin; Close kills and reaps it. The compiler keeps process
// spawning out of its own packages and leaves it to the host, so ttsc supplies
// the same behavior as tsc's.
func spawnContentMapper(command []string, dir string, stderr io.Writer) (io.ReadWriteCloser, error) {
  if len(command) == 0 {
    return nil, errors.New("content mapper declares no command to run")
  }
  cmd := contentMapperCommand(command, dir, stderr)
  stdin, err := cmd.StdinPipe()
  if err != nil {
    return nil, err
  }
  stdout, err := cmd.StdoutPipe()
  if err != nil {
    return nil, err
  }
  if err := cmd.Start(); err != nil {
    return nil, err
  }
  return &contentMapperProcess{cmd: cmd, stdin: stdin, stdout: stdout}, nil
}

func contentMapperCommand(command []string, dir string, stderr io.Writer) *exec.Cmd {
  cmd := exec.Command(command[0], command[1:]...)
  cmd.Dir = dir
  cmd.Stderr = stderr
  cmd.WaitDelay = time.Second
  return cmd
}

// contentMapperProcess adapts a mapper's stdout (read) and stdin (write) into
// one io.ReadWriteCloser.
type contentMapperProcess struct {
  cmd    *exec.Cmd
  stdin  io.WriteCloser
  stdout io.Reader
}

func (p *contentMapperProcess) Read(b []byte) (int, error)  { return p.stdout.Read(b) }
func (p *contentMapperProcess) Write(b []byte) (int, error) { return p.stdin.Write(b) }

// ExitCode reports the process's exit code once it has been reaped; the
// mapper host reads it to describe a mapper that exited early.
func (p *contentMapperProcess) ExitCode() (int, bool) {
  if p.cmd.ProcessState == nil {
    return 0, false
  }
  return p.cmd.ProcessState.ExitCode(), true
}

// Close kills and reaps the process.
func (p *contentMapperProcess) Close() error {
  return endContentMapper(p.stdin, p.cmd.Process.Kill, p.cmd.Wait)
}

// endContentMapper kills a mapper before it waits, so one that ignores the end
// of its input cannot hold the compiler. Refusals to close or kill leave the
// wait to report the end.
func endContentMapper(stdin io.Closer, kill, wait func() error) error {
  _ = stdin.Close()
  _ = kill()
  return contentMapperCloseError(wait())
}

// contentMapperCloseError reads the end of a mapper that Close killed. Its exit
// status is the kill, and a descendant that still holds its output is not ttsc's;
// neither is a close error.
func contentMapperCloseError(err error) error {
  if _, ok := errors.AsType[*exec.ExitError](err); ok {
    return nil
  }
  if errors.Is(err, exec.ErrWaitDelay) {
    return nil
  }
  return err
}
