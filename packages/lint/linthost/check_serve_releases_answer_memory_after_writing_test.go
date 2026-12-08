package linthost

import (
  "bytes"
  "fmt"
  "io"
  "strings"
  "sync"
  "testing"
)

// TestCheckServeReleasesAnswerMemoryAfterWriting verifies the resident lint
// host asks for an answer's garbage to be returned to the OS only after writing
// that answer, once per answer (#2017).
//
// An idle host kept the heap its last check grew to, and a workspace watch
// keeps one host per plugin and project, so the watch ran out of memory before
// its first build. A release before the answer is written would delay it.
//
//  1. Serve two cycles through the actual check-serve loop with a releaser
//     that records, when the loop calls it, how many answers were written.
//  2. Require both answers, a cancelling call before each request is handled
//     and a scheduling call after each answer is written.
//
// @evidence contracts/testing.md#behavioral-verification runCheckServeWithIO serves real cycles over a temporary project; the supplied releaser records the written answers synchronously when the loop calls it.
// @evidence contracts/testing.md#independent-expectations Two request lines must produce two answers, and the release contract places one cancelling call before each request and one scheduling call after each answer.
// @evidence contracts/testing.md#distinguishing-cases A scheduling call before its answer records one answer too few, a cancelling call after the answer one too many, and a missing call shortens the record, each failing the exact comparison; the residentmemory unit owns idleness, cancellation and asynchrony.
// @evidence contracts/testing.md#execution-ownership In-package Go unit drives the serve loop in the test process; the releaser is replaced, so no collection runs and no binary starts.
func TestCheckServeReleasesAnswerMemoryAfterWriting(t *testing.T) {
  root := seedLintProject(t, "var legacy = 1;\nJSON.stringify(legacy);\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  out := &answerCountingWriter{}
  releases := &recordingReleaser{written: out.answers}
  previous := newAnswerMemoryReleaser
  newAnswerMemoryReleaser = func() answerMemoryReleaser { return releases }
  defer func() { newAnswerMemoryReleaser = previous }()

  status := runCheckServeWithIO(
    strings.NewReader("{}\n{}\n"),
    out,
    io.Discard,
    []string{"--cwd", root, "--plugins-json", lintManifest(t)},
  )
  if status != 0 {
    t.Fatalf("check-serve status = %d", status)
  }
  if out.answers() != 2 {
    t.Fatalf("answers = %d, want 2", out.answers())
  }
  if got := fmt.Sprint(releases.observed); got != "[before 0 after 1 before 1 after 2]" {
    t.Fatalf("answers written at each call = %s, want [before 0 after 1 before 1 after 2]", got)
  }
}

// recordingReleaser records how many answers were written whenever the loop
// reports a request or an answer to it.
type recordingReleaser struct {
  written  func() int
  observed []string
}

func (r *recordingReleaser) AfterAnswer() {
  r.observed = append(r.observed, fmt.Sprintf("after %d", r.written()))
}

func (r *recordingReleaser) BeforeRequest() {
  r.observed = append(r.observed, fmt.Sprintf("before %d", r.written()))
}

// answerCountingWriter counts newline-terminated answers.
type answerCountingWriter struct {
  mutex  sync.Mutex
  buffer bytes.Buffer
}

func (w *answerCountingWriter) Write(data []byte) (int, error) {
  w.mutex.Lock()
  defer w.mutex.Unlock()
  return w.buffer.Write(data)
}

func (w *answerCountingWriter) answers() int {
  w.mutex.Lock()
  defer w.mutex.Unlock()
  return bytes.Count(w.buffer.Bytes(), []byte("\n"))
}
