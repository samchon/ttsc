//go:build windows

package sourceprocess

import (
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "strings"
  "unsafe"

  "golang.org/x/sys/windows"
)

// retainWindowsTarget runs while the inner still holds the suspended original.
// PID is only an enrollment coordinate: creation and job membership must match,
// and subsequent retirement waits use this retained object without a lookup.
// Failure closes the newly acquired handle and never authorizes RUN.
func retainWindowsTarget(started startedTarget, job windows.Handle) (windows.Handle, error) {
  if !started.valid() || job == 0 || job == windows.InvalidHandle {
    return 0, fmt.Errorf("invalid suspended target identity or job")
  }
  handle, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, started.Pid)
  if err != nil {
    return 0, err
  }
  pid, identityErr := windows.GetProcessId(handle)
  created, creationErr := windowsProcessCreation(handle)
  var member int32
  isProcessInJob := windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")
  ok, _, membershipErr := isProcessInJob.Call(uintptr(handle), uintptr(job), uintptr(unsafe.Pointer(&member)))
  if ok != 0 {
    membershipErr = nil
  }
  if err := started.admit(observedTarget{pid: pid, created: created, member: member != 0, err: errors.Join(identityErr, creationErr, membershipErr)}); err != nil {
    return 0, errors.Join(err, windows.CloseHandle(handle))
  }
  return handle, nil
}

func windowsProcessCreation(handle windows.Handle) (uint64, error) {
  var created, exited, kernel, user windows.Filetime
  err := windows.GetProcessTimes(handle, &created, &exited, &kernel, &user)
  return uint64(created.HighDateTime)<<32 | uint64(created.LowDateTime), err
}

// waitWindowsTarget distinguishes completed original-object waiting from job
// accounting. Callers use INFINITE only after successful owned termination or
// normal original completion; failed termination must not hang on a live target.
func waitWindowsTarget(handle windows.Handle, milliseconds uint32) error {
  state, err := windows.WaitForSingleObject(handle, milliseconds)
  if err != nil {
    return err
  }
  if state != windows.WAIT_OBJECT_0 {
    return fmt.Errorf("unexpected native target wait state %d", state)
  }
  return nil
}

// windowsLaunch is the text that CreateProcess receives for a request.
type windowsLaunch struct {
  application string
  commandLine string
  environment []string
}

// newWindowsLaunch preserves the selected executable, argv0, the verbatim
// argument policy and the environment. The inner already runs in req.Cwd, which
// matches exec.Cmd's relative executable authority before CreateProcess performs
// its own child-directory change. exec.Cmd already completed the environment when
// it started the inner, so completing it again changes nothing.
func newWindowsLaunch(req request, environment []string) (windowsLaunch, error) {
  selected := exec.Command(req.Command, req.Args...)
  if selected.Err != nil {
    return windowsLaunch{}, selected.Err
  }
  selected.Env = environment
  executable, err := filepath.Abs(selected.Path)
  if err != nil {
    return windowsLaunch{}, err
  }
  argv := append([]string{req.Command}, req.Args...)
  if req.Argv0 != nil {
    argv[0] = *req.Argv0
  }
  for i, arg := range argv {
    if i == 0 || !req.WindowsVerbatimArguments {
      argv[i] = windows.EscapeArg(arg)
    }
  }
  return windowsLaunch{application: executable, commandLine: strings.Join(argv, " "), environment: selected.Environ()}, nil
}

// environmentBlock ends every entry and the whole block with a zero; an empty
// block still holds two.
func environmentBlock(entries []string) ([]uint16, error) {
  var block []uint16
  for _, entry := range entries {
    encoded, err := windows.UTF16FromString(entry)
    if err != nil {
      return nil, err
    }
    block = append(block, encoded...)
  }
  if len(block) == 0 {
    block = append(block, 0)
  }
  return append(block, 0), nil
}

// startWindowsTarget creates the target suspended and keeps its original process
// and primary-thread handles, so publication and waiting never look up a reused
// PID. Only the duplicated standard handles are inherited, and they are released
// after creation on every path; no broker or shell takes part.
func startWindowsTarget(req request, environment []string, input *os.File) (*suspendedTarget, error) {
  launch, err := newWindowsLaunch(req, environment)
  if err != nil {
    return nil, err
  }
  application, err := windows.UTF16PtrFromString(launch.application)
  if err != nil {
    return nil, err
  }
  commandLine, err := windows.UTF16PtrFromString(launch.commandLine)
  if err != nil {
    return nil, err
  }
  cwd, err := windows.UTF16PtrFromString(req.Cwd)
  if err != nil {
    return nil, err
  }
  block, err := environmentBlock(launch.environment)
  if err != nil {
    return nil, err
  }
  handles := make([]windows.Handle, 3)
  defer func() {
    for _, handle := range handles {
      if handle != 0 {
        _ = windows.CloseHandle(handle)
      }
    }
  }()
  for i, file := range []*os.File{input, os.Stdout, os.Stderr} {
    if err := windows.DuplicateHandle(windows.CurrentProcess(), windows.Handle(file.Fd()), windows.CurrentProcess(), &handles[i], 0, true, windows.DUPLICATE_SAME_ACCESS); err != nil {
      return nil, err
    }
  }
  attributes, err := windows.NewProcThreadAttributeList(1)
  if err != nil {
    return nil, err
  }
  defer attributes.Delete()
  if err = attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&handles[0]), uintptr(len(handles))*unsafe.Sizeof(handles[0])); err != nil {
    return nil, err
  }
  startup := windows.StartupInfoEx{ProcThreadAttributeList: attributes.List()}
  startup.Cb = uint32(unsafe.Sizeof(startup))
  startup.Flags = windows.STARTF_USESTDHANDLES
  startup.StdInput, startup.StdOutput, startup.StdErr = handles[0], handles[1], handles[2]
  var info windows.ProcessInformation
  err = windows.CreateProcess(application, commandLine, nil, nil, true, windows.CREATE_SUSPENDED|windows.CREATE_UNICODE_ENVIRONMENT|windows.EXTENDED_STARTUPINFO_PRESENT, &block[0], cwd, &startup.StartupInfo, &info)
  runtime.KeepAlive(handles)
  runtime.KeepAlive(block)
  if err != nil {
    return nil, err
  }
  return &suspendedTarget{
    pid:     int(info.ProcessId),
    created: func() (uint64, error) { return windowsProcessCreation(info.Process) },
    resume:  func() (uint32, error) { return windows.ResumeThread(info.Thread) },
    wait:    func() error { return waitWindowsTarget(info.Process, windows.INFINITE) },
    exitCode: func() (uint32, error) {
      var code uint32
      err := windows.GetExitCodeProcess(info.Process, &code)
      return code, err
    },
    close: func() error {
      return errors.Join(windows.CloseHandle(info.Thread), windows.CloseHandle(info.Process))
    },
  }, nil
}
