//go:build linux

package sourceprocess

import "golang.org/x/sys/unix"

const orphanReaping = "owned"

func prepareReaper() error { return unix.Prctl(unix.PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) }

func reapGroup(group int) error {
  return reapExited(func() (int, error) {
    var status unix.WaitStatus
    return unix.Wait4(-group, &status, unix.WNOHANG, nil)
  })
}
