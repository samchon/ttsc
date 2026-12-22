//go:build linux

package sourceprocess

import "golang.org/x/sys/unix"

// observeExit observes child termination without consuming its wait status.
// WNOWAIT keeps the PID allocated until the owner has signalled its group.
func observeExit(pid int) <-chan error {
  finished := make(chan error, 1)
  go func() {
    var info unix.Siginfo
    finished <- awaitExitEvent(func() (int, error, error) {
      return 1, nil, unix.Waitid(unix.P_PID, pid, &info, unix.WEXITED|unix.WNOWAIT, nil)
    })
  }()
  return finished
}
