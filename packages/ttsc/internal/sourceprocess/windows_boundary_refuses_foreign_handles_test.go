//go:build windows

package sourceprocess

import (
  "os"
  "path/filepath"
  "reflect"
  "slices"
  "testing"

  "golang.org/x/sys/windows"
)

// TestWindowsBoundaryRefusesForeignHandles verifies the Windows calls that own a
// command, with a real job and with this process as the foreign target.
//
//  1. Count an empty job and refuse to count without one.
//  2. Refuse to retain this process: by its real identity, since it is outside
//     the job, and by an incomplete one.
//  3. Require a running process and an invalid handle to be unfinished waits.
//  4. Require the text that CreateProcess receives, and refuse a command that
//     does not exist.
//
// @evidence contracts/testing.md#behavioral-verification The real adapters call the system on a job and a process that already exist.
// @evidence contracts/testing.md#independent-expectations Counts follow from a job that nothing entered; command lines are literals of the Windows quoting rules.
// @evidence contracts/testing.md#distinguishing-cases A null job would count the caller's own job; verbatim arguments keep their text while argv0 is still quoted. An environment that is complete keeps its hidden entry of a drive, its empty value and its own spelling of SystemRoot.
// @evidence contracts/testing.md#execution-ownership In-package Windows unit; it starts no process.
func TestWindowsBoundaryRefusesForeignHandles(t *testing.T) {
  job, err := createWindowsJob(`Local\ttsc-unit-` + filepath.Base(t.TempDir()) + t.Name())
  if err != nil {
    t.Fatal(err)
  }
  defer windows.CloseHandle(job)
  if active, err := windowsJobActive(job); err != nil || active != 0 {
    t.Fatalf("an empty job counts %d, %v", active, err)
  }
  for _, invalid := range []windows.Handle{0, windows.InvalidHandle} {
    if _, err := windowsJobActive(invalid); err == nil {
      t.Errorf("job %v was counted", invalid)
    }
  }
  if err := joinWindowsJob(`Local\ttsc-unit-missing`); err == nil {
    t.Error("a job that does not exist was joined")
  }

  self := windows.CurrentProcess()
  created, err := windowsProcessCreation(self)
  if err != nil || created == 0 {
    t.Fatalf("creation = %d, %v", created, err)
  }
  identity := startedTarget{Version: 1, Pid: uint32(os.Getpid()), Created: created}
  for _, row := range []struct {
    started startedTarget
    job     windows.Handle
  }{{identity, job}, {identity, 0}, {identity, windows.InvalidHandle}, {startedTarget{}, job}} {
    if handle, err := retainWindowsTarget(row.started, row.job); err == nil || handle != 0 {
      t.Errorf("%+v was retained for job %v", row.started, row.job)
    }
  }
  for _, handle := range []windows.Handle{self, windows.Handle(0)} {
    if err := waitWindowsTarget(handle, 0); err == nil {
      t.Errorf("handle %v counts as ended", handle)
    }
  }

  tool := filepath.Join(t.TempDir(), "tool.exe")
  if err := os.WriteFile(tool, nil, 0600); err != nil {
    t.Fatal(err)
  }
  argv0 := "my tool"
  req := request{Command: tool, Argv0: &argv0, Args: []string{"a b", `c"d`, "", "e"}}
  complete := []string{"=C:=C:\\work", "A=1", "B=", "SystemRoot=D:\\Windows"}
  for verbatim, want := range map[bool]string{false: `"my tool" "a b" c\"d "" e`, true: `"my tool" a b c"d  e`} {
    req.WindowsVerbatimArguments = verbatim
    launch, err := newWindowsLaunch(req, complete)
    if err != nil || launch.application != tool || launch.commandLine != want || !slices.Equal(launch.environment, complete) {
      t.Errorf("verbatim=%v launches %+v, %v", verbatim, launch, err)
    }
  }
  if _, err := newWindowsLaunch(request{Command: tool + ".missing"}, complete); err == nil {
    t.Error("a missing program was launched")
  }
  for _, row := range []struct {
    entries []string
    want    []uint16
  }{{nil, []uint16{0, 0}}, {[]string{"A=1", "B="}, []uint16{'A', '=', '1', 0, 'B', '=', 0, 0}}} {
    if block, err := environmentBlock(row.entries); err != nil || !reflect.DeepEqual(block, row.want) {
      t.Errorf("environment %q is %v, %v", row.entries, block, err)
    }
  }
  if _, err := environmentBlock([]string{"A=\x00"}); err == nil {
    t.Error("an entry with a zero was accepted")
  }
}
