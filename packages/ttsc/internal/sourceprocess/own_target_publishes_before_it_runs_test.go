package sourceprocess

import (
  "encoding/json"
  "errors"
  "io"
  "os"
  "path/filepath"
  "strings"
  "syscall"
  "testing"
)

// TestOwnTargetPublishesBeforeItRuns verifies the helper that owns a suspended
// target inside the Windows job.
//
// The owner outside the job can stop the target only if the target's identity
// was published while it could not run yet.
//
//  1. Deliver START and RUN, and require at each read what the helper has done.
//  2. End the control stream early or send another byte, refuse each native
//     operation and block each file, comparing what ran, the exit code and the
//     record, and requiring that no unpublished identity stays behind.
//  3. Tell a publication that is still pending from one that cannot be read.
//  4. Admit only the published process inside the owned job.
//
// @evidence contracts/testing.md#behavioral-verification The real ownTarget reads the request and writes the private files; joining the job and the target process are supplied as values.
// @evidence contracts/testing.md#independent-expectations File contents, exit codes and records are literals of the protocol with the owner.
// @evidence contracts/testing.md#distinguishing-cases Each row changes one answer of the sequence that succeeds.
// @evidence contracts/testing.md#execution-ownership In-package Go unit for every system; it starts no process.
func TestOwnTargetPublishesBeforeItRuns(t *testing.T) {
  refused := errors.New("refused")
  body := `{"version":1,"command":"tool","args":["a"],"cwd":"/","env":null,"inputBase64":"AP8K"}`
  failed := func(message string) string {
    return `{"version":1,"pid":9,"status":null,"signal":null,"error":{"code":"EPROCESS","message":"` + message + `"},"cancelled":false,"cleanup":{"directChildJoined":false,"boundaryEmpty":false,"orphanReaping":""}}`
  }
  for _, row := range []struct {
    name, request, control                    string
    join, start, created, resume, wait, query error
    suspended                                 uint32
    steps                                     string
    exit                                      int
    record                                    string
    // blocked names a file that the helper cannot write.
    blocked string
  }{
    {name: "success", request: body, control: "\x01\x02", suspended: 1, steps: "join start resume wait close",
      record: `{"version":1,"pid":9,"status":7,"signal":null,"cancelled":false,"cleanup":{"directChildJoined":true,"boundaryEmpty":false,"orphanReaping":""}}`},
    {name: "foreign job", request: body, control: "\x01\x02", join: refused, steps: "join", exit: 2},
    {name: "missing request", control: "\x01\x02", steps: "join", exit: 2},
    {name: "malformed request", request: "{", control: "\x01\x02", steps: "join", exit: 2},
    {name: "unreadable input", request: strings.Replace(body, "AP8K", "%", 1), control: "\x01\x02", steps: "join", exit: 2,
      record: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"EINVAL","message":"illegal base64 data at input byte 0"},"cancelled":false,"cleanup":{"directChildJoined":false,"boundaryEmpty":false,"orphanReaping":""}}`},
    {name: "no place to report readiness", request: body, control: "\x01\x02", blocked: "ready", steps: "join", exit: 2},
    {name: "no place to publish", request: body, control: "\x01\x02", blocked: "started.pending", steps: "join start close", exit: 2},
    {name: "a folder in place of the publication", request: body, control: "\x01\x02", blocked: "started.json", steps: "join start close", exit: 2},
    {name: "no place for the record", request: body, control: "\x01\x02", suspended: 1, blocked: "result.json", steps: "join start resume wait close", exit: 2},
    {name: "cancelled before START", request: body, steps: "join", exit: 2},
    {name: "RUN in place of START", request: body, control: "\x02\x02", steps: "join", exit: 2},
    {name: "missing program", request: body, control: "\x01\x02", start: os.ErrNotExist, steps: "join start",
      record: `{"version":1,"pid":0,"status":null,"signal":null,"error":{"code":"ENOENT","message":"file does not exist"},"cancelled":false,"cleanup":{"directChildJoined":false,"boundaryEmpty":false,"orphanReaping":""}}`},
    {name: "unknown creation", request: body, control: "\x01\x02", created: refused, steps: "join start close", exit: 2},
    {name: "cancelled before RUN", request: body, control: "\x01", steps: "join start close", exit: 2},
    {name: "START in place of RUN", request: body, control: "\x01\x01", steps: "join start close", exit: 2},
    {name: "refused resume", request: body, control: "\x01\x02", resume: refused, steps: "join start resume close", record: failed("refused")},
    {name: "resumed by another", request: body, control: "\x01\x02", suspended: 2, steps: "join start resume close", record: failed("source target primary thread had unexpected suspend count 2")},
    {name: "refused wait", request: body, control: "\x01\x02", suspended: 1, wait: refused, steps: "join start resume wait close", record: failed("refused")},
    {name: "refused exit code", request: body, control: "\x01\x02", suspended: 1, query: refused, steps: "join start resume wait close",
      record: strings.Replace(failed("refused"), `"directChildJoined":false`, `"directChildJoined":true`, 1)},
  } {
    t.Run(row.name, func(t *testing.T) {
      dir := t.TempDir()
      if row.request != "" {
        if err := os.WriteFile(filepath.Join(dir, "request.json"), []byte(row.request), 0600); err != nil {
          t.Fatal(err)
        }
      }
      if row.blocked != "" {
        if err := os.Mkdir(filepath.Join(dir, row.blocked), 0o755); err != nil {
          t.Fatal(err)
        }
      }
      var steps []string
      step := func(name string) { steps = append(steps, name) }
      holds := func(name string) string {
        data, err := os.ReadFile(filepath.Join(dir, name))
        if err != nil {
          return "missing"
        }
        return string(data)
      }
      reads := 0
      control := readerFunc(func(buffer []byte) (int, error) {
        reads++
        switch reads {
        case 1:
          if holds("ready") != "" || strings.Join(steps, " ") != "join" {
            t.Errorf("START was awaited after %v, ready=%q", steps, holds("ready"))
          }
        case 2:
          if row.control != "" && (holds("started.json") != `{"version":1,"pid":9,"created":42}` || strings.Join(steps, " ") != "join start") {
            t.Errorf("RUN was awaited after %v, started=%q", steps, holds("started.json"))
          }
        }
        if reads > len(row.control) {
          return 0, io.EOF
        }
        buffer[0] = row.control[reads-1]
        return 1, nil
      })
      exit := ownTarget([]string{`Local\job`, dir}, control, io.Discard, targetSystem{
        join: func(name string) error {
          step("join")
          if name != `Local\job` || holds("ready") != "missing" {
            t.Errorf("joined %q, ready=%q", name, holds("ready"))
          }
          return row.join
        },
        start: func(req request, _ []string, input *os.File) (*suspendedTarget, error) {
          step("start")
          if data, err := io.ReadAll(input); err != nil || string(data) != "\x00\xff\n" || req.Command != "tool" {
            t.Errorf("started %q with %q, %v", req.Command, data, err)
          }
          if row.start != nil {
            return nil, row.start
          }
          return &suspendedTarget{
            pid:      9,
            created:  func() (uint64, error) { return 42, row.created },
            resume:   func() (uint32, error) { step("resume"); return row.suspended, row.resume },
            wait:     func() error { step("wait"); return row.wait },
            exitCode: func() (uint32, error) { return 7, row.query },
            close:    func() error { step("close"); return nil },
          }, nil
        },
      })
      want := row.record
      if want == "" {
        want = "missing"
      }
      if exit != row.exit || strings.Join(steps, " ") != row.steps || holds("result.json") != want {
        t.Errorf("exit=%d steps=%v record=%s\nwant exit=%d steps=%s record=%s", exit, steps, holds("result.json"), row.exit, row.steps, want)
      }
      if pending := holds("started.pending"); pending != "missing" {
        t.Errorf("an unpublished identity stayed behind: %s", pending)
      }
    })
  }
  if ownTarget([]string{"job"}, strings.NewReader(""), io.Discard, targetSystem{}) != 2 {
    t.Error("a helper without a directory was accepted")
  }

  published := startedTarget{Version: 1, Pid: 9, Created: 42}
  for _, row := range []struct {
    text    string
    err     error
    started startedTarget
    pending bool
    refused bool
  }{
    {text: `{"version":1,"pid":9,"created":42}`, started: published},
    {err: &os.PathError{Op: "open", Path: "started.json", Err: os.ErrNotExist}, pending: true, refused: true},
    {err: &os.PathError{Op: "open", Path: "started.json", Err: syscall.Errno(32)}, pending: true, refused: true},
    {err: &os.PathError{Op: "open", Path: "started.json", Err: os.ErrPermission}, refused: true},
    {text: `{"version":1,"pid":9`, refused: true},
    {text: `{"version":1,"pid":"9","created":42}`, refused: true},
    {refused: true},
  } {
    if started, pending, err := readStarted([]byte(row.text), row.err); started != row.started || pending != row.pending || (err != nil) != row.refused {
      t.Errorf("reading %q with %v is %+v, pending=%t, %v", row.text, row.err, started, pending, err)
    }
  }
  for _, incomplete := range []startedTarget{{}, {Version: 2, Pid: 9, Created: 42}, {Version: 1, Created: 42}, {Version: 1, Pid: 9}} {
    if incomplete.valid() {
      t.Errorf("incomplete publication %+v is valid", incomplete)
    }
  }
  if !published.valid() || published.admit(observedTarget{pid: 9, created: 42, member: true}) != nil {
    t.Error("the published target was refused")
  }
  for _, foreign := range []observedTarget{
    {pid: 8, created: 42, member: true},
    {pid: 9, created: 43, member: true},
    {pid: 9, created: 42},
    {pid: 9, created: 42, member: true, err: refused},
  } {
    if err := published.admit(foreign); err == nil || (foreign.err != nil && !errors.Is(err, refused)) {
      t.Errorf("%+v was admitted: %v", foreign, err)
    }
  }
  if data, err := json.Marshal(published); err != nil || string(data) != `{"version":1,"pid":9,"created":42}` {
    t.Errorf("publication = %s, %v", data, err)
  }
}

type readerFunc func([]byte) (int, error)

func (read readerFunc) Read(buffer []byte) (int, error) { return read(buffer) }
