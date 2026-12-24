//go:build darwin

package sourceprocess

import "golang.org/x/sys/unix"

// observeExit uses NOTE_EXIT without reaping the direct child. The parent's
// retained wait status prevents PID reuse until exec.Cmd.Wait consumes it, also
// when the child had exited before the registration.
func observeExit(pid int) <-chan error {
  finished := make(chan error, 1)
  queue, err := unix.Kqueue()
  if err != nil {
    finished <- err
    return finished
  }
  var event unix.Kevent_t
  unix.SetKevent(&event, pid, unix.EVFILT_PROC, unix.EV_ADD|unix.EV_ENABLE|unix.EV_ONESHOT)
  event.Fflags = unix.NOTE_EXIT
  if _, err = unix.Kevent(queue, []unix.Kevent_t{event}, nil, nil); err != nil {
    _ = unix.Close(queue)
    finished <- exitRegistrationError(err)
    return finished
  }
  go func() {
    defer unix.Close(queue)
    var events [1]unix.Kevent_t
    finished <- awaitExitEvent(func() (int, error, error) {
      count, err := unix.Kevent(queue, nil, events[:], nil)
      if count > 0 && events[0].Flags&unix.EV_ERROR != 0 {
        return count, unix.Errno(events[0].Data), err
      }
      return count, nil, err
    })
  }()
  return finished
}
