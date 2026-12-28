package sourceprocess

import (
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "syscall"

  "github.com/samchon/ttsc/packages/ttsc/driver/atomicfile"
)

// startedTarget binds admission to the original suspended process. The inner
// holds its creation handles until RUN or helper exit; the outer acquires and
// validates its own non-inheritable wait handle before authorizing execution.
type startedTarget struct {
  Version int    `json:"version"`
  Pid     uint32 `json:"pid"`
  Created uint64 `json:"created"`
}

// valid reports a complete publication, which is not yet an identity.
func (started startedTarget) valid() bool {
  return started.Version == 1 && started.Pid != 0 && started.Created != 0
}

// sharingViolation is the refusal of Windows to open a file that another handle
// holds without sharing it.
const sharingViolation = syscall.Errno(32)

// readStarted decodes what a read of the publication returned. A missing file or
// a sharing violation means that the publication is pending, not that the helper
// failed or that a target was enrolled: Windows can briefly refuse reads while
// the complete file is renamed into place. The command owner goes on observing
// helper exit, cancellation and deadline.
//
// WARNING (#1718): keep pending acquisition separate from process identity.
// Malformed JSON and other refusals end the acquisition at once, and readable
// bytes grant no RUN permission: retainWindowsTarget must still obtain the
// original process by PID, creation identity and owned job membership. Never
// classify its errors as a pending publication, fabricate a joined target from an
// empty job, or replace the identity proof with a retry grace period.
func readStarted(data []byte, err error) (started startedTarget, pending bool, failure error) {
  if err != nil {
    return startedTarget{}, errors.Is(err, os.ErrNotExist) || errors.Is(err, sharingViolation), err
  }
  if err := json.Unmarshal(data, &started); err != nil {
    return startedTarget{}, false, err
  }
  return started, false, nil
}

// observedTarget is what the system says about a process opened by its PID.
type observedTarget struct {
  pid     uint32
  created uint64
  member  bool
  err     error
}

// admit requires the opened process to be the published one inside the owned
// job. A PID is only an enrollment coordinate; it may have been reused.
func (started startedTarget) admit(observed observedTarget) error {
  if observed.err != nil || observed.pid != started.Pid || observed.created != started.Created || !observed.member {
    return errors.Join(errors.New("suspended target identity or job membership differs"), observed.err)
  }
  return nil
}

// targetSystem is what the helper needs from Windows.
type targetSystem struct {
  // join enters the named job.
  join func(job string) error

  // start creates the target of req suspended, with the given environment. The
  // request that the helper read has none.
  start func(req request, environment []string, input *os.File) (*suspendedTarget, error)
}

type suspendedTarget struct {
  pid     int
  created func() (uint64, error)

  // resume returns the suspend count that it found.
  resume   func() (uint32, error)
  wait     func() error
  exitCode func() (uint32, error)
  close    func() error
}

// writeRequest leaves req in dir for the helper, without its environment. The
// file outlives a killed owner and an unproved boundary, and an environment holds
// tokens. The owner starts the helper with that environment instead.
func writeRequest(dir string, req request) error {
  req.Env = nil
  data, _ := json.Marshal(req)
  return os.WriteFile(filepath.Join(dir, "request.json"), data, 0600)
}

// ownTarget is the helper inside the job. It enters the job before it reads
// START, publishes the suspended target before it reads RUN, and only then
// resumes it. Its result is available before the owner joins the tree. A
// cancellation before RUN can lack a PID only when the suspended identity was not
// published; no target code then ran. The target gets the environment of the
// helper, which is the one of the request; see writeRequest.
func ownTarget(args []string, in io.Reader, errOut io.Writer, system targetSystem) int {
  if len(args) != 2 {
    return 2
  }
  if err := system.join(args[0]); err != nil {
    fmt.Fprintln(errOut, err)
    return 2
  }
  dir := args[1]
  data, err := os.ReadFile(filepath.Join(dir, "request.json"))
  if err != nil {
    return 2
  }
  var req request
  if json.Unmarshal(data, &req) != nil {
    return 2
  }
  if err = os.WriteFile(filepath.Join(dir, "ready"), nil, 0600); err != nil {
    return 2
  }
  if !awaitJobStep(in, jobStart) {
    return 2
  }
  location := filepath.Join(dir, "result.json")
  input, _, err := openInput(req, dir)
  if err != nil {
    _ = writeResult(location, failure("EINVAL", err.Error()))
    return 2
  }
  // Descendants may retain this file without FILE_SHARE_DELETE. The outer
  // removes it after joining the job, instead of it being deleted here.
  defer input.Close()
  target, err := system.start(req, os.Environ(), input)
  if err != nil {
    _ = writeResult(location, commandResult(0, nil, err))
    return 0
  }
  defer target.close()
  if err := publishTarget(dir, target); err != nil {
    fmt.Fprintln(errOut, err)
    return 2
  }
  if !awaitJobStep(in, jobRun) {
    return 2
  }
  value := runTarget(target)
  if err := input.Close(); err != nil {
    value.Error = &processError{Code: "EIO", Message: err.Error()}
  }
  if err := writeResult(location, value); err != nil {
    fmt.Fprintln(errOut, err)
    return 2
  }
  return 0
}

func awaitJobStep(in io.Reader, step byte) bool {
  var received [1]byte
  _, err := io.ReadFull(in, received[:])
  return err == nil && received[0] == step
}

// publishTarget writes the complete identity before its final name exists.
func publishTarget(dir string, target *suspendedTarget) error {
  created, err := target.created()
  if err != nil {
    return err
  }
  data, _ := json.Marshal(startedTarget{Version: 1, Pid: uint32(target.pid), Created: created})
  return atomicfile.Replace(filepath.Join(dir, "started.pending"), filepath.Join(dir, "started.json"), func(file *os.File) error {
    _, err := file.Write(data)
    return err
  })
}

// runTarget resumes the target once and joins it.
func runTarget(target *suspendedTarget) result {
  value := result{Version: 1, Pid: target.pid}
  count, err := target.resume()
  if err == nil && count != 1 {
    err = fmt.Errorf("source target primary thread had unexpected suspend count %d", count)
  }
  if err == nil {
    err = target.wait()
  }
  if err != nil {
    value.Error = &processError{Code: "EPROCESS", Message: err.Error()}
    return value
  }
  value.Cleanup.DirectChildJoined = true
  code, err := target.exitCode()
  if err != nil {
    value.Error = &processError{Code: "EPROCESS", Message: err.Error()}
    return value
  }
  status := int(code)
  value.Status = &status
  return value
}
