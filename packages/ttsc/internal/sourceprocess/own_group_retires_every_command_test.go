package sourceprocess

import (
  "encoding/json"
  "errors"
  "io"
  "os"
  "os/exec"
  "syscall"
  "testing"
  "testing/synctest"
  "time"
)

// TestOwnGroupRetiresEveryCommand verifies the record of a POSIX command for
// every way it can start, run and end.
//
// The SDK builds plugins through this owner. A record that claims an empty
// boundary while a descendant lives, or that loses a status, a signal or a
// cancellation, corrupts the plugin cache without any other symptom.
//
//  1. Run an authored process through each outcome and compare the whole record.
//  2. Require one kill of the group and one join whenever something was started,
//     and nothing started after a refusal or an early cancellation.
//  3. Require the exact input bytes, and no input file left behind.
//
// @evidence contracts/testing.md#behavioral-verification The real ownGroup and completeGroup decide; the process, its group and the clock are supplied as values.
// @evidence contracts/testing.md#independent-expectations Expected records are literal protocol JSON.
// @evidence contracts/testing.md#distinguishing-cases Exit, signal, failed join, failed observation, survivor, cancellation, deadline and each refusal give different records.
// @evidence contracts/testing.md#execution-ownership In-package Go unit for every system. Each row runs in a synctest bubble, so its deadline costs no time; it starts no process.
func TestOwnGroupRetiresEveryCommand(t *testing.T) {
  status := func(code int) *commandExit { return &commandExit{status: &code} }
  signalled := func(name string) *commandExit { return &commandExit{signal: &name} }
  for _, row := range []struct {
    name string
    req  request
    // cancelled closes the control stream before the launch or once started.
    cancelledBefore, cancelledRunning bool
    prepare, start                    error
    // running keeps the leader alive until its group is killed.
    running     bool
    observation error
    exit        *commandExit
    wait        error
    group       error
    want        string
  }{
    {name: "success", exit: status(0), group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":0,"signal":null,"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "exit status", exit: status(7), wait: &exec.ExitError{}, group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":7,"signal":null,"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "signal", exit: signalled("SIGSEGV"), wait: &exec.ExitError{}, group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":null,"signal":"SIGSEGV","cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "failed join", wait: errors.New("wait refused"), group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":null,"signal":null,"error":{"code":"EIO","message":"wait refused"},"cancelled":false,"cleanup":{"directChildJoined":false,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "failed observation", observation: errors.New("kqueue refused"), exit: status(0), group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":0,"signal":null,"error":{"code":"EPROCESS","message":"kqueue refused"},"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "surviving descendant", exit: status(0),
      want: `{"version":1,"pid":73,"status":0,"signal":null,"error":{"code":"EPROCESS","message":"post-wait group 73 still exists after termination"},"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":false,"orphanReaping":"owned"}}`},
    {name: "cancelled", cancelledRunning: true, running: true, exit: signalled("SIGKILL"), wait: &exec.ExitError{}, group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":null,"signal":"SIGKILL","error":{"code":"ECANCELED","message":"source command cancelled"},"cancelled":true,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "deadline", req: request{TimeoutMs: 1}, running: true, exit: signalled("SIGKILL"), wait: &exec.ExitError{}, group: syscall.ESRCH,
      want: `{"version":1,"pid":73,"status":null,"signal":"SIGKILL","error":{"code":"ETIMEDOUT","message":"source command exceeded its requested timeout"},"cancelled":true,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "cancelled before launch", cancelledBefore: true,
      want: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"ECANCELED","message":"source command cancelled before launch"},"cancelled":true,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "missing program", start: exec.ErrNotFound,
      want: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"ENOENT","message":` + quoted(exec.ErrNotFound.Error()) + `},"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "forbidden program", start: &os.PathError{Op: "fork/exec", Path: "tool", Err: os.ErrPermission},
      want: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"EACCES","message":"fork/exec tool: permission denied"},"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "exhausted system", start: errors.New("resource unavailable"),
      want: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"EIO","message":"resource unavailable"},"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":true,"orphanReaping":"owned"}}`},
    {name: "no reaper", prepare: errors.New("prctl refused"),
      want: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"EPROCESS","message":"prctl refused"},"cancelled":false,"cleanup":{"directChildJoined":false,"boundaryEmpty":false,"orphanReaping":""}}`},
    {name: "verbatim arguments", req: request{WindowsVerbatimArguments: true},
      want: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"EINVAL","message":"Windows verbatim arguments are unavailable on POSIX"},"cancelled":false,"cleanup":{"directChildJoined":false,"boundaryEmpty":false,"orphanReaping":""}}`},
  } {
    verify := func(t *testing.T) {
      directory := t.TempDir()
      cancel := make(chan struct{})
      if row.cancelledBefore {
        close(cancel)
      }
      req := row.req
      req.InputBase64 = "AP8K"
      clock := time.Unix(0, 0)
      starts, kills, joins := 0, 0, 0
      value := ownGroup(req, directory, cancel, io.Discard, io.Discard, groupSystem{
        prepare: func() error { return row.prepare },
        start: func(_ request, input *os.File, _, _ io.Writer) (*groupProcess, error) {
          starts++
          if data, err := io.ReadAll(input); err != nil || string(data) != "\x00\xff\n" {
            t.Errorf("the command read %q, %v", data, err)
          }
          if row.start != nil {
            return nil, row.start
          }
          exited := make(chan error, 1)
          if !row.running {
            exited <- row.observation
          }
          if row.cancelledRunning {
            close(cancel)
          }
          return &groupProcess{
            pid:    73,
            exited: exited,
            wait:   func() (*commandExit, error) { joins++; return row.exit, row.wait },
            reap:   func(int) error { return nil },
            signal: func(group int, signal syscall.Signal) error {
              if group != -73 {
                t.Errorf("signalled %d", group)
              }
              if signal != syscall.SIGKILL {
                return row.group
              }
              kills++
              if row.running {
                exited <- row.observation
              }
              return nil
            },
          }, nil
        },
        orphanReaping: "owned",
        now:           func() time.Time { return clock },
        sleep:         func(pause time.Duration) { clock = clock.Add(pause) },
      })
      data, err := json.Marshal(value)
      if err != nil {
        t.Fatal(err)
      }
      if string(data) != row.want {
        t.Errorf("record:\n%s\nwant:\n%s", data, row.want)
      }
      wantStarts, wantRetired := 1, 1
      if row.cancelledBefore || row.prepare != nil || req.WindowsVerbatimArguments {
        wantStarts, wantRetired = 0, 0
      } else if row.start != nil {
        wantRetired = 0
      }
      if starts != wantStarts || kills != wantRetired || joins != wantRetired {
        t.Errorf("starts=%d kills=%d joins=%d", starts, kills, joins)
      }
      if left, err := os.ReadDir(directory); err != nil || len(left) != 0 {
        t.Errorf("input files left behind: %v, %v", left, err)
      }
    }
    t.Run(row.name, func(t *testing.T) { synctest.Test(t, verify) })
  }
}

func quoted(text string) string {
  data, _ := json.Marshal(text)
  return string(data)
}
