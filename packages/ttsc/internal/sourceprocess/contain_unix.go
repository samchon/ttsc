//go:build !windows

package sourceprocess

import (
  "fmt"
  "io"
  "os"
  "os/exec"
  "syscall"
  "time"

  "golang.org/x/sys/unix"
)

// runCommand owns the command through its process group; see ownGroup.
func runCommand(req request, protocolDir string, cancel <-chan struct{}, out, stderr io.Writer) result {
  return ownGroup(req, protocolDir, cancel, out, stderr, groupSystem{
    prepare:       prepareReaper,
    start:         startGroupProcess,
    orphanReaping: orphanReaping,
    now:           time.Now,
    sleep:         time.Sleep,
  })
}

func startGroupProcess(req request, input *os.File, out, stderr io.Writer) (*groupProcess, error) {
  cmd := groupCommand(req, input, out, stderr)
  if err := cmd.Start(); err != nil {
    return nil, err
  }
  return &groupProcess{
    pid:    cmd.Process.Pid,
    exited: observeExit(cmd.Process.Pid),
    wait: func() (*commandExit, error) {
      err := cmd.Wait()
      if cmd.ProcessState == nil {
        return nil, err
      }
      return unixExit(cmd.ProcessState.Sys().(syscall.WaitStatus)), err
    },
    signal: syscall.Kill,
    reap:   reapGroup,
  }, nil
}

// groupCommand gives the command its own process group before exec. Arguments
// and environment stay native vectors without a shell.
func groupCommand(req request, input *os.File, out, stderr io.Writer) *exec.Cmd {
  cmd := exec.Command(req.Command, req.Args...)
  if req.Argv0 != nil {
    cmd.Args[0] = *req.Argv0
  }
  cmd.Dir, cmd.Env = req.Cwd, environment(req.Env)
  cmd.Stdin = input
  cmd.Stdout, cmd.Stderr = out, stderr
  cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
  return cmd
}

func unixExit(status syscall.WaitStatus) *commandExit {
  if status.Signaled() {
    name := unix.SignalName(unix.Signal(status.Signal()))
    return &commandExit{signal: &name}
  }
  code := status.ExitStatus()
  return &commandExit{status: &code}
}

func runInner(_ []string, _ io.Reader, _ io.Writer, stderr io.Writer) int {
  fmt.Fprintln(stderr, "ttsc: source-process inner command is Windows-only")
  return 2
}
