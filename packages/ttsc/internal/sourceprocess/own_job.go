package sourceprocess

import (
  "errors"
  "fmt"
  "os"
  "time"
)

// The two bytes that the owner of a job writes to its helper.
const (
  jobStart byte = 1 // the helper may create the suspended target
  jobRun   byte = 2 // the target may execute
)

// jobBoundary is a started helper inside its Windows job. ownJob holds every
// decision about it, so it runs and is tested on any system.
type jobBoundary struct {
  pid int

  // joined receives once, when the helper has ended.
  joined <-chan jobHelperEnd

  // ready reports that the helper has entered the job.
  ready func() bool

  // authorize writes jobStart or jobRun; closeControl ends that stream.
  authorize    func(byte) error
  closeControl func()

  // enroll retains the published suspended target. pending means that no
  // complete publication exists yet, which is not a refusal.
  enroll func() (target *jobTarget, pending bool, err error)

  // readResult reads the helper's result record.
  readResult func(*result) error

  // kill ends the helper alone, terminate everything in the job, and active
  // counts what still runs in it.
  kill      func() error
  terminate func() error
  active    func() (uint32, error)

  // tick paces the reads of the private files.
  tick <-chan time.Time
}

type jobHelperEnd struct {
  exit *commandExit
  err  error
}

// jobTarget is the original target process, retained by its own handle.
type jobTarget struct {
  pid   int
  wait  func() error
  close func() error
}

// jobStartFailure describes a helper that did not start. The job must still be
// proved empty.
func jobStartFailure(err error, active func() (uint32, error)) result {
  value := commandResult(0, nil, err)
  value.Cleanup.DirectChildJoined = true
  value.Cleanup.OrphanReaping = "windows-job"
  count, queryErr := active()
  value.Cleanup.BoundaryEmpty = queryErr == nil && count == 0
  if queryErr != nil {
    value.Error = &processError{Code: "EJOB", Message: queryErr.Error()}
  }
  return value
}

// ownJob carries a helper from its entry into the job to a proven empty job.
//
// The helper enters the job before START permits suspended target creation, and
// RUN permits execution only after the original suspended target was retained by
// creation identity and job membership. Cancellation and the deadline are checked
// before both. Cancellation before RUN never admits target code. Normal completion
// also terminates surviving descendants before an empty boundary is reported.
// Failure to terminate or to count reports an unproven boundary.
func ownJob(job jobBoundary, cancel <-chan struct{}, deadline <-chan time.Time) (completed result) {
  value := failure("EPROTOCOL", "source process helper ended without a result")
  started, running, finished, cancelled, helperJoined := false, false, false, false, false
  var target *jobTarget
  var targetErr error
  targetPending := false
  innerResult := false
  defer func() {
    if target != nil {
      if closeErr := target.close(); closeErr != nil {
        completed = cleanupFailure(completed, "EPROCESS", closeErr)
      }
    }
  }()
  expire := func() {
    cancelled, finished = true, true
    value = failure("ETIMEDOUT", "source command exceeded its requested timeout")
  }
  // A tick must not authorize anything after cancellation was already
  // observable. Cancellation concurrent with the write remains owned by the
  // same job and is joined through the termination path.
  authorized := func() bool {
    select {
    case <-cancel:
      cancelled, finished = true, true
    case <-deadline:
      expire()
    default:
    }
    return !finished
  }
  authorize := func(step byte) bool {
    if err := job.authorize(step); err != nil {
      value = failure("EPIPE", err.Error())
      finished = true
      return false
    }
    return true
  }
  for !finished {
    select {
    case <-cancel:
      cancelled, finished = true, true
    case <-deadline:
      expire()
    case end := <-job.joined:
      helperJoined, finished = true, true
      if readErr := job.readResult(&value); readErr != nil {
        value = commandResult(job.pid, end.exit, end.err)
        value.Error = &processError{Code: "EPROTOCOL", Message: readErr.Error()}
      } else {
        innerResult = true
      }
    case <-job.tick:
      if job.readResult(&value) == nil {
        innerResult, finished = true, true
        break
      }
      if !started && job.ready() && authorized() {
        // A failed write may still have delivered START. From this point a
        // missing publication cannot certify that no target was created.
        started = true
        authorize(jobStart)
      }
      if started && !running && !finished {
        target, targetPending, targetErr = job.enroll()
        if targetErr != nil && !targetPending {
          value = failure("EPROCESS", targetErr.Error())
          finished = true
        }
        if targetErr == nil {
          if authorized() {
            running = authorize(jobRun)
            job.closeControl()
          }
        }
      }
    }
  }
  // A helper not yet assigned cannot have created a target. Killing it first
  // closes the only race with a zero accounting observation before assignment.
  if !started && !helperJoined {
    _ = job.kill()
  }
  // This single owner never kills the inner during synchronous enrollment.
  // If cancellation won before enrollment, only an already-published original
  // identity can still be retained here, before termination. Missing identity
  // after START is unknown, even if the job subsequently becomes empty.
  noTarget := !started || (innerResult && value.Version == 1 && value.Pid == 0 && value.Error != nil)
  if started && target == nil && !noTarget && (targetErr == nil || targetPending) {
    target, _, targetErr = job.enroll()
  }
  targetPid := 0
  if target != nil {
    targetPid = target.pid
  }
  originalJoined := innerResult && targetPid > 0 && value.Pid == targetPid && value.Cleanup.DirectChildJoined
  value.Cancelled = cancelled
  if cancelled && value.Error != nil && value.Error.Code == "EPROTOCOL" {
    value = failure("ECANCELED", "source command cancelled")
    value.Cancelled = true
  }
  value.Pid = targetPid
  value.Cleanup.OrphanReaping = "windows-job"
  // Failed termination cannot justify waiting on either the target or the
  // helper's copy pipes, which a surviving target may still hold. Request
  // helper retirement and collect an already-available join; otherwise retain
  // unknown authority and private inputs rather than blocking on a live tree.
  if terminationErr := job.terminate(); terminationErr != nil {
    if !helperJoined {
      if killErr := job.kill(); killErr != nil && !errors.Is(killErr, os.ErrProcessDone) {
        terminationErr = errors.Join(terminationErr, killErr)
      }
      select {
      case <-job.joined:
        helperJoined = true
      default:
      }
    }
    value.Cleanup.DirectChildJoined = helperJoined && (noTarget || originalJoined)
    return cleanupFailure(value, "EJOB", terminationErr)
  }
  if !helperJoined {
    <-job.joined
  }
  value.Cleanup.DirectChildJoined = noTarget || originalJoined
  if target != nil {
    waitErr := target.wait()
    if waitErr != nil {
      value = cleanupFailure(value, "EPROCESS", waitErr)
    }
    value.Cleanup.DirectChildJoined = waitErr == nil
  } else if !noTarget {
    if targetErr == nil {
      targetErr = fmt.Errorf("original target join authority is unavailable")
    }
    value = cleanupFailure(value, "EPROCESS", targetErr)
  }
  for {
    active, queryErr := job.active()
    if queryErr != nil {
      return cleanupFailure(value, "EJOB", queryErr)
    }
    if active == 0 {
      value.Cleanup.BoundaryEmpty = true
      return value
    }
    <-job.tick
  }
}

// cleanupFailure preserves the command's existing diagnostic and status; it
// does not turn an unproved lifetime into a joined command.
func cleanupFailure(value result, code string, err error) result {
  message := err.Error()
  if value.Error != nil {
    message = value.Error.Code + ": " + value.Error.Message + "; " + message
  }
  value.Error = &processError{Code: code, Message: message}
  return value
}
