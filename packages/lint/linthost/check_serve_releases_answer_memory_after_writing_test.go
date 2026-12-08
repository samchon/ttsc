package linthost

import (
  "bytes"
  "io"
  "strings"
  "sync"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestCheckServeReleasesAnswerMemoryAfterWriting verifies the resident lint
// host returns an answer's garbage to the OS only after writing that answer,
// off the answering loop, which leaves it running on exit (#2017).
//
// An idle host kept the heap its last check grew to, and a workspace watch
// keeps one host per plugin and project, so the watch ran out of memory before
// its first build. A release before the answer is written would delay it.
//
//  1. Serve two cycles through the actual check-serve loop with a release that
//     records how many answers were written when it ran.
//  2. Require both answers, and, once the test joins the releaser, at least
//     one release, every one started after at least one answer.
//
// @evidence contracts/testing.md#behavioral-verification runCheckServeWithIO serves real cycles over a temporary project; the supplied release observes the written answers through a locked writer.
// @evidence contracts/testing.md#independent-expectations Two request lines must produce two answers; the ordering follows from the release contract, independent of the Releaser's single-flight timing.
// @evidence contracts/testing.md#distinguishing-cases A release started before any answer reads zero and a loop that never releases records nothing, each failing a distinct assertion; the residentmemory unit owns overlap and asynchrony.
// @evidence contracts/testing.md#execution-ownership In-package Go unit drives the serve loop in the test process; the runtime release is replaced, so no collection runs and no binary starts.
func TestCheckServeReleasesAnswerMemoryAfterWriting(t *testing.T) {
  root := seedLintProject(t, "var legacy = 1;\nJSON.stringify(legacy);\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  out := &answerCountingWriter{}
  var mutex sync.Mutex
  var observed []int
  var releaser *residentmemory.Releaser
  previous := newAnswerMemoryReleaser
  newAnswerMemoryReleaser = func() *residentmemory.Releaser {
    releaser = residentmemory.New(func() {
      // Read first, record late: a release started before its answer reads
      // none, and only the test's own join sees the record.
      written := out.answers()
      time.Sleep(100 * time.Millisecond)
      mutex.Lock()
      observed = append(observed, written)
      mutex.Unlock()
    })
    return releaser
  }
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
  // The loop leaves a running release behind so exit is never delayed; join
  // it here before reading what it observed.
  releaser.Wait()
  mutex.Lock()
  defer mutex.Unlock()
  if len(observed) == 0 {
    t.Fatal("no release followed an answer")
  }
  for _, written := range observed {
    if written < 1 {
      t.Fatalf("a release ran before any answer was written: %v", observed)
    }
  }
}

// answerCountingWriter counts newline-terminated answers under a lock, since
// a release reads it from another goroutine.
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
