package sourceprocess

import (
  "fmt"
  "io"
  "os"
  "syscall"
  "time"
)

// groupSystem starts commands in their own POSIX process group. ownGroup holds
// every decision about such a command, so it runs and is tested on any system.
type groupSystem struct {
  // prepare makes this process the reaper of orphans, where that exists.
  prepare func() error

  // start starts the command as the leader of a new group.
  start func(req request, input *os.File, out, stderr io.Writer) (*groupProcess, error)

  // orphanReaping names who collects the status of orphaned descendants.
  orphanReaping string

  now   func() time.Time
  sleep func(time.Duration)
}

// groupProcess is a started group leader that has not been reaped. Its pid
// reserves the identity of the group until wait returns.
type groupProcess struct {
  pid int

  // exited receives once, when the leader has exited or cannot be observed.
  exited <-chan error

  // wait reaps the leader. A nil exit means that it was not joined.
  wait   func() (*commandExit, error)
  signal func(int, syscall.Signal) error
  reap   func(group int) error
}

// ownGroup runs one command in its own process group. Both cancellation and
// ordinary exit retire any surviving group members. Exit observation leaves the
// direct child unreaped until group termination, so its process-group identity
// cannot be reused before the final signal.
//
// Group signals retire inherited descendants; processes that deliberately leave
// the group are outside this boundary. Native refusal or a group that remains
// after the cleanup budget yields an explicit unproved-cleanup error.
func ownGroup(req request, protocolDir string, cancel <-chan struct{}, out, stderr io.Writer, system groupSystem) (completed result) {
  if req.WindowsVerbatimArguments {
    return failure("EINVAL", "Windows verbatim arguments are unavailable on POSIX")
  }
  if err := system.prepare(); err != nil {
    return failure("EPROCESS", err.Error())
  }
  nothingStarted := cleanupProof{DirectChildJoined: true, BoundaryEmpty: true, OrphanReaping: system.orphanReaping}
  select {
  case <-cancel:
    value := failure("ECANCELED", "source command cancelled before launch")
    value.Cancelled = true
    value.Cleanup = nothingStarted
    return value
  default:
  }
  input, closeInput, err := openInput(req, protocolDir)
  if err != nil {
    return failure("EINVAL", err.Error())
  }
  defer func() {
    if err := closeInput(); err != nil {
      completed.Error = &processError{Code: "EIO", Message: fmt.Sprintf("source process input cleanup failed: %v", err)}
    }
  }()
  process, err := system.start(req, input, out, stderr)
  if err != nil {
    value := commandResult(0, nil, err)
    value.Cleanup = nothingStarted
    return value
  }
  var deadline <-chan time.Time
  if req.TimeoutMs > 0 {
    timer := time.NewTimer(time.Duration(req.TimeoutMs) * time.Millisecond)
    defer timer.Stop()
    deadline = timer.C
  }
  var observationErr error
  cancelled, timedOut, observed := false, false, false
  select {
  case observationErr = <-process.exited:
    observed = true
  case <-cancel:
    cancelled = true
  case <-deadline:
    cancelled, timedOut = true, true
  }
  // The direct child has not been reaped, even if it already exited. Its PID
  // therefore still reserves this group identity during the final signal.
  var exit *commandExit
  runErr, retirementErr := completeGroup(process.pid, groupOperations{
    signal: process.signal,
    wait: func() error {
      if !observed {
        observationErr = <-process.exited
      }
      var err error
      exit, err = process.wait()
      return err
    },
    reap:  process.reap,
    now:   system.now,
    sleep: system.sleep,
  })
  value := commandResult(process.pid, exit, runErr)
  value.Cancelled = cancelled
  value.Cleanup.OrphanReaping = system.orphanReaping
  if retirementErr != nil {
    value.Error = &processError{Code: "EPROCESS", Message: retirementErr.Error()}
    return value
  }
  value.Cleanup.BoundaryEmpty = true
  if observationErr != nil {
    value.Error = &processError{Code: "EPROCESS", Message: observationErr.Error()}
  }
  if timedOut {
    value.Error = &processError{Code: "ETIMEDOUT", Message: "source command exceeded its requested timeout"}
  }
  if cancelled && !timedOut {
    value.Error = &processError{Code: "ECANCELED", Message: "source command cancelled"}
  }
  return value
}
