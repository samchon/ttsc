package linthost

import (
  "encoding/json"
  "io"
  "path/filepath"
  "runtime"
  "strings"
  "sync"
  "testing"
  "testing/synctest"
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
//  2. End the input: the host exits with success, and right after an answer it
//     leaves no release scheduled.
//  3. Send two requests at once: while the host writes an answer, no release of
//     the one before is scheduled any more.
//  4. Run the release every host uses by default: it forces a collection.
//
// @evidence contracts/testing.md#behavioral-verification The real request loops of check-serve and lsp-serve answer over a temporary project through pipes. The supplied release records the answer written by then, and the Go runtime counts the collection the default release forces.
// @evidence contracts/testing.md#independent-expectations One answered request owes one release after its answer, and the authored source breaks no-var. Wait returns only when nothing is scheduled, so it runs a release that was not cancelled. The runtime counts a forced collection apart from its own.
// @evidence contracts/testing.md#distinguishing-cases Each loop schedules and cancels for itself: a host without a release never calls it, a release before the answer finds no finding in the output, and a request or an end of the input that cancels nothing leads to a release during the next answer or after the exit. The residentmemory unit owns the idle period.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files. The loops run in a synctest bubble, so the period costs no time, and no binary starts.
func TestResidentLintHostsReleaseAnswerMemoryAfterWriting(t *testing.T) {
  // The runtime counts the forced collections of the whole process.
  runAlone(t)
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
    {"check-serve", "{}\n", fixtureProcess.serveCheckRequests},
    {"lsp-serve", string(diagnostics) + "\n", fixtureProcess.serveLSPRequests},
  } {
    synctest.Test(t, func(t *testing.T) {
      // 1. The idle, still-resident host.
      out := &answerLog{}
      released := make(chan string, 8)
      memory := residentmemory.New(func() { released <- out.text() }, time.Minute)
      in, requests := io.Pipe()
      exited := make(chan int, 1)
      go func() { exited <- host.serve(in, out, io.Discard, args, memory) }()
      if _, err := io.WriteString(requests, host.request); err != nil {
        t.Fatal(err)
      }
      time.Sleep(time.Hour)
      synctest.Wait()
      if len(released) != 1 {
        t.Errorf("%s: one answer led to %d releases: %q", host.name, len(released), out.text())
      } else if answer := <-released; !strings.Contains(answer, "no-var") || !strings.HasSuffix(answer, "\n") {
        t.Errorf("%s: a release ran before the answer was written: %q", host.name, answer)
      }

      // 2. The end of the input.
      requests.Close()
      if code := <-exited; code != 0 {
        t.Errorf("%s: the host exited with %d", host.name, code)
      }
      left := residentmemory.New(func() {
        t.Errorf("%s: a release stayed scheduled past the end of the input", host.name)
      }, time.Minute)
      if code := host.serve(strings.NewReader(host.request), io.Discard, io.Discard, args, left); code != 0 {
        t.Errorf("%s: the host exited with %d", host.name, code)
      }
      left.Wait()

      // 3. The request that ends the idleness. Waiting lets the period of a
      // release that is still scheduled pass.
      answers := 0
      scheduled := residentmemory.New(func() {
        t.Errorf("%s: a release stayed scheduled into answer %d", host.name, answers)
      }, time.Minute)
      host.serve(strings.NewReader(host.request+host.request), answerFunc(func(data []byte) (int, error) {
        answers++
        scheduled.Wait()
        return len(data), nil
      }), io.Discard, args, scheduled)
      if answers != 2 {
        t.Errorf("%s: %d answers to two requests", host.name, answers)
      }
    })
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
