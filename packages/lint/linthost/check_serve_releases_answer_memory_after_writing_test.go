package linthost

import (
  "io"
  "runtime"
  "strings"
  "sync"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestCheckServeReleasesAnswerMemoryAfterWriting verifies the resident lint
// host returns an answer's garbage to the OS once it idles after writing that
// answer, while it stays resident (#2017).
//
// An idle host kept the heap its last check grew to, and a workspace watch
// keeps one host per plugin and project, so the watch ran out of memory before
// its first build. A release before the answer is written would delay it.
//
//  1. Send the request loop one cycle and keep its input open: one release
//     follows the written answer.
//  2. End the input: the host exits with success.
//  3. Run the release every host uses by default: it forces a collection.
//
// @evidence contracts/testing.md#behavioral-verification The real request loop of check-serve answers a cycle over a temporary project through pipes. The supplied release records the answer written by then, and the Go runtime counts the collection the default release forces.
// @evidence contracts/testing.md#independent-expectations One answered request owes one release after its answer, and the authored source breaks no-var. The runtime counts a forced collection apart from its own.
// @evidence contracts/testing.md#distinguishing-cases A host without a release never calls it, and a release before the answer finds no finding in the output. The residentmemory unit owns the idle period and the cancellation by a request.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files; the loop and the timer run in this process, and no binary starts.
func TestCheckServeReleasesAnswerMemoryAfterWriting(t *testing.T) {
  const patience = 30 * time.Second
  root := seedLintProject(t, "var legacy = 1;\nJSON.stringify(legacy);\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})

  // 1. The idle, still-resident host.
  out := &answerLog{}
  released := make(chan string, 8)
  memory := residentmemory.New(func() { released <- out.text() }, time.Millisecond)
  in, requests := io.Pipe()
  exited := make(chan int, 1)
  go func() {
    exited <- serveCheckRequests(in, out, io.Discard, []string{"--cwd", root, "--plugins-json", lintManifest(t)}, memory)
  }()
  if _, err := io.WriteString(requests, "{}\n"); err != nil {
    t.Fatal(err)
  }
  select {
  case answer := <-released:
    if !strings.Contains(answer, "no-var") || !strings.HasSuffix(answer, "\n") {
      t.Fatalf("a release ran before the answer was written: %q", answer)
    }
  case <-time.After(patience):
    t.Fatalf("the idle host released nothing after its answer: %q", out.text())
  }

  // 2. The end of the input.
  requests.Close()
  select {
  case code := <-exited:
    if code != 0 {
      t.Fatalf("the host exited with %d", code)
    }
  case <-time.After(patience):
    t.Fatal("the host did not exit at the end of its input")
  }
  memory.Wait()
  if len(released) != 0 {
    t.Fatalf("one answer led to %d releases", 1+len(released))
  }

  // 3. The release of a real host.
  var before, after runtime.MemStats
  runtime.ReadMemStats(&before)
  collecting := residentmemory.New(nil, 0)
  collecting.AfterAnswer()
  collecting.Wait()
  runtime.ReadMemStats(&after)
  if after.NumForcedGC == before.NumForcedGC {
    t.Fatal("the default release forced no collection")
  }
}

// answerLog keeps what a host wrote while another goroutine reads it.
type answerLog struct {
  mutex  sync.Mutex
  buffer strings.Builder
}

func (l *answerLog) Write(data []byte) (int, error) {
  l.mutex.Lock()
  defer l.mutex.Unlock()
  return l.buffer.Write(data)
}

func (l *answerLog) text() string {
  l.mutex.Lock()
  defer l.mutex.Unlock()
  return l.buffer.String()
}
