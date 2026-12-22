//go:build windows

package sourceprocess

import (
  "encoding/json"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "time"
  "unsafe"

  "golang.org/x/sys/windows"
)

// runCommand owns the command through a named Windows job; see ownJob for the
// order of its handshakes. The job contains CreateProcess descendants without
// breakaway permission; processes created through external brokers such as WMI
// are outside that Windows ownership mechanism. Private control files use the
// caller's user security boundary, not isolation from other processes running as
// that user.
//
// A boundary that was not proved empty keeps its private directory, instead of
// deleting input that a surviving process might still own.
func runCommand(req request, protocolDir string, cancel <-chan struct{}, out, errOut io.Writer) (completed result) {
  dir, err := os.MkdirTemp(protocolDir, "ttsc-source-process-")
  if err != nil {
    return failure("EIO", err.Error())
  }
  boundaryAcquired := false
  defer func() {
    if boundaryAcquired && (!completed.Cleanup.BoundaryEmpty || !completed.Cleanup.DirectChildJoined) {
      return
    }
    if cleanupErr := os.RemoveAll(dir); cleanupErr != nil {
      completed.Error = &processError{Code: "EIO", Message: cleanupErr.Error()}
    }
  }()
  data, err := json.Marshal(req)
  if err != nil {
    return failure("EINVAL", err.Error())
  }
  if err = os.WriteFile(filepath.Join(dir, "request.json"), data, 0600); err != nil {
    return failure("EIO", err.Error())
  }
  jobName := "Local\\" + filepath.Base(dir)
  job, err := createWindowsJob(jobName)
  if err != nil {
    return failure("EJOB", err.Error())
  }
  defer func() {
    if closeErr := windows.CloseHandle(job); closeErr != nil {
      completed.Error = &processError{Code: "EJOB", Message: closeErr.Error()}
    }
  }()
  executable, err := os.Executable()
  if err != nil {
    return failure("EIO", err.Error())
  }
  cmd := exec.Command(executable, "__source-process", "--inner", jobName, dir)
  cmd.Dir, cmd.Env = req.Cwd, environment(req.Env)
  cmd.Stdout, cmd.Stderr = out, errOut
  control, err := cmd.StdinPipe()
  if err != nil {
    return failure("EIO", err.Error())
  }
  defer control.Close()
  active := func() (uint32, error) { return windowsJobActive(job) }
  if err = cmd.Start(); err != nil {
    return jobStartFailure(err, active)
  }
  boundaryAcquired = true
  joined := make(chan jobHelperEnd, 1)
  go func() {
    err := cmd.Wait()
    var exit *commandExit
    if cmd.ProcessState != nil {
      status := cmd.ProcessState.ExitCode()
      exit = &commandExit{status: &status}
    }
    joined <- jobHelperEnd{exit: exit, err: err}
  }()
  ticker := time.NewTicker(10 * time.Millisecond)
  defer ticker.Stop()
  var deadline <-chan time.Time
  if req.TimeoutMs > 0 {
    timer := time.NewTimer(time.Duration(req.TimeoutMs) * time.Millisecond)
    defer timer.Stop()
    deadline = timer.C
  }
  return ownJob(jobBoundary{
    pid:    cmd.Process.Pid,
    joined: joined,
    ready: func() bool {
      _, err := os.Stat(filepath.Join(dir, "ready"))
      return err == nil
    },
    authorize: func(step byte) error {
      _, err := control.Write([]byte{step})
      return err
    },
    closeControl: func() { _ = control.Close() },
    enroll: func() (*jobTarget, bool, error) {
      started, pending, err := readStarted(os.ReadFile(filepath.Join(dir, "started.json")))
      if err != nil {
        return nil, pending, err
      }
      handle, err := retainWindowsTarget(started, job)
      if err != nil {
        return nil, false, err
      }
      return &jobTarget{
        pid:   int(started.Pid),
        wait:  func() error { return waitWindowsTarget(handle, windows.INFINITE) },
        close: func() error { return windows.CloseHandle(handle) },
      }, false, nil
    },
    readResult: func(value *result) error { return readResult(filepath.Join(dir, "result.json"), value) },
    kill:       cmd.Process.Kill,
    terminate:  func() error { return windows.TerminateJobObject(job, 1) },
    active:     active,
    tick:       ticker.C,
  }, cancel, deadline)
}

// createWindowsJob creates a job that ends its processes when its last handle
// closes. Only the owner keeps a handle, so its unexpected exit also ends the
// helper and every inherited descendant.
func createWindowsJob(name string) (windows.Handle, error) {
  text, err := windows.UTF16PtrFromString(name)
  if err != nil {
    return 0, err
  }
  job, err := windows.CreateJobObject(nil, text)
  if err != nil {
    return 0, err
  }
  limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
  limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
    _ = windows.CloseHandle(job)
    return 0, err
  }
  return job, nil
}

// joinWindowsJob puts this process into the named job. Membership survives the
// closing of the handle.
func joinWindowsJob(name string) error {
  text, err := windows.UTF16PtrFromString(name)
  if err != nil {
    return err
  }
  openJob := windows.NewLazySystemDLL("kernel32.dll").NewProc("OpenJobObjectW")
  handle, _, callErr := openJob.Call(0x0001|0x0004, 0, uintptr(unsafe.Pointer(text)))
  if handle == 0 {
    return callErr
  }
  if err = windows.AssignProcessToJobObject(windows.Handle(handle), windows.CurrentProcess()); err != nil {
    _ = windows.CloseHandle(windows.Handle(handle))
    return err
  }
  return windows.CloseHandle(windows.Handle(handle))
}

func runInner(args []string, in io.Reader, _, errOut io.Writer) int {
  return ownTarget(args, in, errOut, targetSystem{join: joinWindowsJob, start: startWindowsTarget})
}

func windowsJobActive(job windows.Handle) (uint32, error) {
  // A null job can query the ambient job on Windows. Only an explicitly
  // acquired job handle may establish this command's owned boundary.
  if job == 0 || job == windows.InvalidHandle {
    return 0, windows.ERROR_INVALID_HANDLE
  }
  // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION has four LARGE_INTEGER fields
  // followed by four DWORD counters, with ActiveProcesses the seventh field.
  accounting := struct {
    UserTime, KernelTime, PeriodUserTime, PeriodKernelTime           int64
    PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses uint32
  }{}
  err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&accounting)), uint32(unsafe.Sizeof(accounting)), nil)
  return accounting.ActiveProcesses, err
}
