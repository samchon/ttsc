package lspserver

import (
  "io"
  "os/exec"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/internal/e2etrace"
)

// pluginProcesses is where a NativePluginSource meets the operating system. The
// source writes the whole request into the command before it is passed here and
// decides on every answer after it, so both can be tested without a process.
type pluginProcesses struct {
  // run starts the command and waits for it. Its output is in the command's
  // own writers when run returns.
  run func(command *exec.Cmd) error

  // start starts a resident plugin and leaves it running.
  start func(command *exec.Cmd) (*residentProcess, error)
}

// residentProcess is a running resident plugin: its two protocol streams, and
// retire, which kills and reaps it after the streams were closed.
type residentProcess struct {
  stdin  io.WriteCloser
  stdout io.ReadCloser
  retire func()
}

// operations returns the processes the source was built with, or the native
// ones.
func (s *NativePluginSource) operations() pluginProcesses {
  if s.processes.run != nil {
    return s.processes
  }
  return pluginProcesses{run: runPluginProcess, start: startPluginProcess}
}

func runPluginProcess(command *exec.Cmd) error {
  observation := e2etrace.BeginCommand(command, "Run")
  err := childprocess.Run(command)
  observation.Result(err)
  stdout, stderr := command.Stdout.(*childprocess.Buffer), command.Stderr.(*childprocess.Buffer)
  observation.Output(stdout.Bytes(), stderr.Bytes(), stdout.Exceeded, stderr.Exceeded)
  return err
}

func startPluginProcess(command *exec.Cmd) (*residentProcess, error) {
  stdin, err := command.StdinPipe()
  if err != nil {
    return nil, err
  }
  stdout, err := command.StdoutPipe()
  if err != nil {
    _ = stdin.Close()
    return nil, err
  }
  observation := e2etrace.BeginCommand(command, "Start")
  err = command.Start()
  observation.Result(err)
  if err != nil {
    _ = stdin.Close()
    _ = stdout.Close()
    return nil, err
  }
  return &residentProcess{stdin: stdin, stdout: stdout, retire: func() {
    _ = command.Process.Kill()
    observation.BeginWait()
    observation.Result(command.Wait())
  }}, nil
}
