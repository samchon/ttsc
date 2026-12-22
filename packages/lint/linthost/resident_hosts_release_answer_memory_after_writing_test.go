package linthost

import (
  "encoding/json"
  "io"
  "path/filepath"
  "runtime"
  "strings"
  "sync"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestResidentLintHostsReleaseAnswerMemoryAfterWriting verifies each resident
// lint host returns an answer's garbage to the OS once it idles after writing
// that answer, while it stays resident (#2017).
//
// An idle host kept the heap its last check grew to, and a workspace watch
// keeps one host per plugin and project, so the watch ran out of memory before
// its first build. A release before the answer is written would delay it, and
// one during the next request would delay that.
//
//  1. Send each request loop one request and keep its input open: one release
//     follows the written answer.
//  2. End the input: the host exits with success.
//  3. Send two requests at once with a period that never ends: while the host
//     writes an answer, no release of the one before is scheduled any more.
//  4. Run the release every host uses by default: it forces a collection.
//
// @evidence contracts/testing.md#behavioral-verification The real request loops of check-serve and lsp-serve answer over a temporary project through pipes. The supplied release records the answer written by then, and the Go runtime counts the collection the default release forces.
// @evidence contracts/testing.md#independent-expectations One answered request owes one release after its answer, and the authored source breaks no-var. Wait returns only when nothing is scheduled. The runtime counts a forced collection apart from its own.
// @evidence contracts/testing.md#distinguishing-cases Each loop schedules and cancels for itself: a host without a release never calls it, a release before the answer finds no finding in the output, and a request that cancels nothing leaves Wait blocked. The residentmemory unit owns the idle period.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files; the loops and the timer run in this process, and no binary starts.
func TestResidentLintHostsReleaseAnswerMemoryAfterWriting(t *testing.T) {
  const patience = 30 * time.Second
  root := seedLintProject(t, "var legacy = 1;\nJSON.stringify(legacy);\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  args := []string{"--cwd", root, "--plugins-json", lintManifest(t)}
  diagnostics, err := json.Marshal(serveLSPRequest{
    Verb: "lsp-diagnostics",
    URI:  lintTestFileURI(t, filepath.Join(root, "src", "main.ts")),
  })
  if err != nil {
    t.Fatal(err)
  }

  for _, host := range []struct {
    name, request string
    serve         func(in io.Reader, out, errOut io.Writer, args []string, memory *residentmemory.Releaser) int
  }{
    {"check-serve", "{}\n", serveCheckRequests},
    {"lsp-serve", string(diagnostics) + "\n", serveLSPRequests},
  } {
    // 1. The idle, still-resident host.
    out := &answerLog{}
    released := make(chan string, 8)
    memory := residentmemory.New(func() { released <- out.text() }, time.Millisecond)
    in, requests := io.Pipe()
    exited := make(chan int, 1)
    go func() { exited <- host.serve(in, out, io.Discard, args, memory) }()
    if _, err := io.WriteString(requests, host.request); err != nil {
      t.Fatal(err)
    }
    select {
    case answer := <-released:
      if !strings.Contains(answer, "no-var") || !strings.HasSuffix(answer, "\n") {
        t.Fatalf("%s: a release ran before the answer was written: %q", host.name, answer)
      }
    case <-time.After(patience):
      t.Fatalf("%s: the idle host released nothing after its answer: %q", host.name, out.text())
    }

    // 2. The end of the input.
    requests.Close()
    select {
    case code := <-exited:
      if code != 0 {
        t.Fatalf("%s: the host exited with %d", host.name, code)
      }
    case <-time.After(patience):
      t.Fatalf("%s: the host did not exit at the end of its input", host.name)
    }
    memory.Wait()
    if len(released) != 0 {
      t.Fatalf("%s: one answer led to %d releases", host.name, 1+len(released))
    }

    // 3. The request that ends the idleness.
    scheduled := residentmemory.New(nil, time.Hour)
    answers := 0
    host.serve(strings.NewReader(host.request+host.request), answerFunc(func(data []byte) (int, error) {
      answers++
      settled := make(chan struct{})
      go func() {
        scheduled.Wait()
        close(settled)
      }()
      select {
      case <-settled:
      case <-time.After(patience):
        t.Fatalf("%s: a release stayed scheduled into answer %d", host.name, answers)
      }
      return len(data), nil
    }), io.Discard, args, scheduled)
    scheduled.BeforeRequest()
    if answers != 2 {
      t.Fatalf("%s: %d answers to two requests", host.name, answers)
    }
  }

  // 4. The release of a real host.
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

// answerFunc sees each answer while the host writes it.
type answerFunc func(data []byte) (int, error)

func (write answerFunc) Write(data []byte) (int, error) { return write(data) }
