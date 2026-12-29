package sourceprocess

import (
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "strings"
  "testing"
  "time"
)

// TestOwnJobOrdersEveryHandshake verifies the owner of a Windows job against a
// helper that behaves, stops or refuses at every step.
//
// The order is the safety: target code may run only after the suspended target
// was retained, and an empty job may be reported only after termination. A
// mistake leaves compilers running on a user's machine, or deletes the input of
// a live one, and shows on no other system.
//
//  1. Script a helper for each fault and let ownJob carry it to its end.
//  2. Compare the exact sequence of steps and the whole record.
//  3. Repeat each script, since a tick and an event can be ready together.
//  4. Describe a helper that never started with an empty, a filled and an
//     unreadable job.
//
// @evidence contracts/testing.md#behavioral-verification The real ownJob decides every step; the helper, the target and the job are supplied as values.
// @evidence contracts/testing.md#independent-expectations Step sequences and records are literals of the protocol between owner and helper.
// @evidence contracts/testing.md#distinguishing-cases Each row changes one step of the sequence that succeeds.
// @evidence contracts/testing.md#execution-ownership In-package Go unit for every system; it starts no process.
func TestOwnJobOrdersEveryHandshake(t *testing.T) {
  record := func(pid int, status, failure string, cancelled, joined, empty bool) string {
    if failure != "" {
      code, message, _ := strings.Cut(failure, ": ")
      failure = `"error":{"code":"` + code + `","message":"` + message + `"},`
    }
    return fmt.Sprintf(`{"version":1,"pid":%d,"status":%s,"signal":null,%s"cancelled":%t,"cleanup":{"directChildJoined":%t,"boundaryEmpty":%t,"orphanReaping":"windows-job"}}`, pid, status, failure, cancelled, joined, empty)
  }
  cancel := func(job *authoredJob) { close(job.cancel) }
  expire := func(job *authoredJob) { job.deadline <- time.Time{} }
  complete := func(job *authoredJob) {
    job.record = `{"version":1,"pid":9,"status":0,"signal":null,"cancelled":false,"cleanup":{"directChildJoined":true}}`
  }
  end := func(status int) func(*authoredJob) {
    return func(job *authoredJob) { job.end(status) }
  }
  refused := errors.New("refused")
  full := "start retain run close-control terminate wait release"
  for _, row := range []struct {
    name  string
    job   authoredJob
    steps string
    want  string
  }{
    {"success", authoredJob{on: map[string]func(*authoredJob){"run": complete}}, full, record(9, "0", "", false, true, true)},
    {"success of an ended helper", authoredJob{on: map[string]func(*authoredJob){"run": func(job *authoredJob) { complete(job); job.end(0) }}}, full, record(9, "0", "", false, true, true)},
    {"slow helper", authoredJob{readyAfter: 5, enrollAfter: 5, on: map[string]func(*authoredJob){"run": complete}}, full, record(9, "0", "", false, true, true)},
    {"descendants end slowly", authoredJob{alive: 3, on: map[string]func(*authoredJob){"run": complete}}, full, record(9, "0", "", false, true, true)},
    {"helper dies outside the job", authoredJob{readyAfter: -1, on: map[string]func(*authoredJob){"begin": end(2)}}, "terminate", record(0, "2", "EPROTOCOL: no record", false, true, true)},
    {"helper dies under the target", authoredJob{on: map[string]func(*authoredJob){"run": end(1)}}, full, record(9, "1", "EPROTOCOL: no record", false, true, true)},
    {"target is not launched", authoredJob{enrollAfter: -1, on: map[string]func(*authoredJob){"start": func(job *authoredJob) {
      job.record = `{"version":1,"pid":0,"error":{"code":"ENOENT","message":"no tool"}}`
    }}}, "start terminate", record(0, "null", "ENOENT: no tool", false, true, true)},
    {"cancelled before START", authoredJob{on: map[string]func(*authoredJob){"begin": cancel}}, "kill terminate", record(0, "null", "ECANCELED: source command cancelled", true, true, true)},
    {"expired before START", authoredJob{on: map[string]func(*authoredJob){"begin": expire}}, "kill terminate", record(0, "null", "ETIMEDOUT: source command exceeded its requested timeout", true, true, true)},
    {"cancelled before RUN", authoredJob{on: map[string]func(*authoredJob){"start": cancel}}, "start retain terminate wait release", record(9, "null", "ECANCELED: source command cancelled", true, true, true)},
    {"expired before RUN", authoredJob{on: map[string]func(*authoredJob){"start": expire}}, "start retain terminate wait release", record(9, "null", "ETIMEDOUT: source command exceeded its requested timeout", true, true, true)},
    {"cancelled with an unknown target", authoredJob{enrollAfter: -1, on: map[string]func(*authoredJob){"start": cancel}}, "start terminate", record(0, "null", "EPROCESS: ECANCELED: source command cancelled; no publication", true, false, true)},
    {"cancelled while running", authoredJob{on: map[string]func(*authoredJob){"run": cancel}}, full, record(9, "null", "ECANCELED: source command cancelled", true, true, true)},
    {"expired while running", authoredJob{on: map[string]func(*authoredJob){"run": expire}}, full, record(9, "null", "ETIMEDOUT: source command exceeded its requested timeout", true, true, true)},
    {"foreign target", authoredJob{enroll: refused}, "start terminate", record(0, "null", "EPROCESS: EPROCESS: refused; refused", false, false, true)},
    {"START is not delivered", authoredJob{authorize: map[byte]error{jobStart: refused}}, "start retain terminate wait release", record(9, "null", "EPIPE: refused", false, true, true)},
    {"RUN is not delivered", authoredJob{authorize: map[byte]error{jobRun: refused}}, full, record(9, "null", "EPIPE: refused", false, true, true)},
    {"job is not terminated after success", authoredJob{terminate: refused, on: map[string]func(*authoredJob){"run": func(job *authoredJob) { complete(job); job.end(0) }}}, "", record(9, "0", "EJOB: refused", false, true, false)},
    {"job is not terminated while running", authoredJob{terminate: refused, on: map[string]func(*authoredJob){"run": cancel}}, "start retain run close-control terminate kill release", record(9, "null", "EJOB: ECANCELED: source command cancelled; refused", true, false, false)},
    {"helper is not ended", authoredJob{terminate: refused, kill: refused, on: map[string]func(*authoredJob){"run": cancel}}, "start retain run close-control terminate kill release", record(9, "null", "EJOB: ECANCELED: source command cancelled; refused\\nrefused", true, false, false)},
    {"target is not joined", authoredJob{wait: refused, on: map[string]func(*authoredJob){"run": complete}}, full, record(9, "0", "EPROCESS: refused", false, false, true)},
    {"job is not counted", authoredJob{count: refused, on: map[string]func(*authoredJob){"run": complete}}, full, record(9, "0", "EJOB: refused", false, true, false)},
    {"handle is not released", authoredJob{release: refused, on: map[string]func(*authoredJob){"run": complete}}, full, record(9, "0", "EPROCESS: refused", false, true, true)},
  } {
    t.Run(row.name, func(t *testing.T) {
      for range 20 {
        job := row.job
        value := job.own()
        data, err := json.Marshal(value)
        if err != nil {
          t.Fatal(err)
        }
        if steps := strings.Join(job.steps, " "); row.steps != "" && steps != row.steps {
          t.Fatalf("steps %q, want %q", steps, row.steps)
        }
        if string(data) != row.want {
          t.Fatalf("record:\n%s\nwant:\n%s", data, row.want)
        }
        if value.Cleanup.BoundaryEmpty && job.alive != 0 {
          t.Fatalf("an empty job was reported with %d processes in it", job.alive)
        }
      }
    })
  }

  for _, row := range []struct {
    active uint32
    err    error
    code   string
    empty  bool
  }{{0, nil, "ENOENT", true}, {1, nil, "ENOENT", false}, {0, refused, "EJOB", false}} {
    value := jobStartFailure(os.ErrNotExist, func() (uint32, error) { return row.active, row.err })
    if value.Pid != 0 || value.Error == nil || value.Error.Code != row.code || value.Cleanup != (cleanupProof{DirectChildJoined: true, BoundaryEmpty: row.empty, OrphanReaping: "windows-job"}) {
      t.Errorf("a helper that did not start is recorded as %+v, %+v", value, value.Error)
    }
  }
}

// authoredJob scripts a helper and its target. on runs after a step was taken.
type authoredJob struct {
  on map[string]func(*authoredJob)

  // readyAfter and enrollAfter count the polls that still find nothing; -1
  // finds nothing for ever.
  readyAfter, enrollAfter int

  // alive counts the processes that termination leaves for one more poll each.
  alive uint32

  authorize                                     map[byte]error
  enroll, terminate, kill, wait, count, release error

  record   string
  steps    []string
  ended    bool
  joined   chan jobHelperEnd
  cancel   chan struct{}
  deadline chan time.Time
}

func (job *authoredJob) step(name string) {
  if name != "begin" {
    job.steps = append(job.steps, name)
  }
  if action := job.on[name]; action != nil {
    action(job)
  }
}

func (job *authoredJob) end(status int) {
  if !job.ended {
    job.ended = true
    job.joined <- jobHelperEnd{exit: &commandExit{status: &status}}
  }
}

func (job *authoredJob) own() result {
  job.joined = make(chan jobHelperEnd, 1)
  job.cancel = make(chan struct{})
  job.deadline = make(chan time.Time, 1)
  ticks := make(chan time.Time)
  close(ticks)
  after := func(polls *int) bool {
    if *polls > 0 {
      *polls--
      return false
    }
    return *polls == 0
  }
  job.step("begin")
  return ownJob(jobBoundary{
    pid:    5,
    joined: job.joined,
    ready:  func() bool { return after(&job.readyAfter) },
    authorize: func(step byte) error {
      job.step(map[byte]string{jobStart: "start", jobRun: "run"}[step])
      return job.authorize[step]
    },
    closeControl: func() { job.step("close-control") },
    enroll: func() (*jobTarget, bool, error) {
      if !after(&job.enrollAfter) {
        return nil, true, errors.New("no publication")
      }
      if job.enroll != nil {
        return nil, false, job.enroll
      }
      job.step("retain")
      return &jobTarget{
        pid:   9,
        wait:  func() error { job.step("wait"); return job.wait },
        close: func() error { job.step("release"); return job.release },
      }, false, nil
    },
    readResult: func(value *result) error {
      if job.record == "" {
        return errors.New("no record")
      }
      *value = result{}
      return json.Unmarshal([]byte(job.record), value)
    },
    kill: func() error {
      job.step("kill")
      if job.kill == nil {
        job.end(1)
      }
      return job.kill
    },
    terminate: func() error {
      job.step("terminate")
      if job.terminate == nil {
        job.end(1)
      }
      return job.terminate
    },
    active: func() (uint32, error) {
      if job.alive > 0 {
        job.alive--
      }
      return job.alive, job.count
    },
    tick: ticks,
  }, job.cancel, job.deadline)
}
