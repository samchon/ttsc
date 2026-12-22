package lspserver

import "os/exec"

// refusingPluginProcesses is a system without any plugin program: every command
// fails to start.
func refusingPluginProcesses() pluginProcesses {
  return pluginProcesses{
    run:   func(*exec.Cmd) error { return exec.ErrNotFound },
    start: func(*exec.Cmd) (*residentProcess, error) { return nil, exec.ErrNotFound },
  }
}
