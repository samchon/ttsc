package utility

import (
  "encoding/json"
  "io"
  "os"
  "strings"
  "sync"
  "sync/atomic"
  "testing"
  "testing/synctest"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestResidentHostsReleaseAnswerMemoryAfterWriting verifies every resident
// utility host releases an answer's garbage once it idles after writing that
// answer, while it stays resident (#2017, #2334).
//
// An idle host kept the heap its last answer grew to. A workspace watch keeps
// one check host per plugin and project, so the watch ran out of memory before
// its first build, and a bundler keeps its transform hosts as long. A release
// before the answer is written would delay it.
//
//  1. Run each host over a project, and send it one request.
//  2. Let the idle period pass with its input open, and read its answer.
//  3. Require a release that began after the whole answer was written.
//  4. Send two requests at once to a host whose answers outlast the idle period.
//     Require no release during an answer and one after the last. End the input
//     of a host right after its answer, and require none.
//
// @evidence contracts/testing.md#behavioral-verification The request loops of check-serve, build-serve, transform-serve and serve answer over their own streams through the releaser they are given, whose release records how much the host had written.
// @evidence contracts/testing.md#independent-expectations The answer read from the stream gives the byte count a release after it must have seen; it is not taken from the releaser. A release left behind at the end of the input runs when its period passes, and is counted.
// @evidence contracts/testing.md#distinguishing-cases Each host owns its request loop, so each must schedule its own release: a host that schedules none, or only before it writes, never records a release at the answer's length, one that does not announce a request releases during its answer, and one that leaves its timer behind releases after it ended. The residentmemory unit owns the idle period and the return of memory to the OS.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files and in-process pipes, in synctest bubbles, so no period costs time.
func TestResidentHostsReleaseAnswerMemoryAfterWriting(t *testing.T) {
  type host func(in io.Reader, out io.Writer, args []string, memory *residentmemory.Releaser) int
  check := func(in io.Reader, out io.Writer, args []string, memory *residentmemory.Releaser) int {
    return serveChecks("check-serve", in, out, os.Stderr, args, nil, memory)
  }
  build := func(in io.Reader, out io.Writer, args []string, memory *residentmemory.Releaser) int {
    return serveChecks("build-serve", in, out, os.Stderr, args, nil, memory)
  }
  transform := func(in io.Reader, out io.Writer, _ []string, memory *residentmemory.Releaser) int {
    return runTransformServe(in, out, io.Discard, nil, nil, nil, memory)
  }
  serve := func(in io.Reader, out io.Writer, args []string, memory *residentmemory.Releaser) int {
    return serveSources(in, out, os.Stderr, args, nil, memory)
  }
  for _, c := range []struct {
    host, main, answer string
    request            map[string]any
    run                host
  }{
    {host: "check-serve", main: "export const value: number = 'text';\n", request: map[string]any{}, answer: "2322", run: check},
    {host: "build-serve", main: "export const value: number = 'text';\n", request: map[string]any{}, answer: "2322", run: build},
    {host: "transform-serve", main: "export const value = 1;\n", request: map[string]any{"nonce": "release", "args": []string{"--cwd"}}, answer: `"ttscTransformServe"`, run: transform},
    {host: "serve", main: "export const value = 1;\n", request: map[string]any{"file": "src/main.ts"}, answer: `"found":true`, run: serve},
  } {
    t.Run(c.host, func(t *testing.T) {
      root := writeCheckServeProject(t, c.main)
      if args, ok := c.request["args"].([]string); ok {
        c.request["args"] = append(args, root)
      }
      request, err := json.Marshal(c.request)
      if err != nil {
        t.Fatal(err)
      }
      synctest.Test(t, func(t *testing.T) {
        output := &countedWriter{}
        var released atomic.Int64
        memory := residentmemory.New(func() { released.Store(output.written.Load()) }, time.Minute)

        // 1. One request.
        in, requests := io.Pipe()
        ended := make(chan int, 1)
        go func() { ended <- c.run(in, output, []string{"--cwd", root}, memory) }()
        if _, err := io.WriteString(requests, string(request)+"\n"); err != nil {
          t.Fatal(err)
        }

        // 2. Its answer, on a host whose input is still open.
        time.Sleep(time.Hour)
        synctest.Wait()
        text := output.text()
        if !strings.Contains(text, c.answer) {
          t.Errorf("no answer with %s: %q", c.answer, text)
        }

        // 3. A release that follows it.
        if got := released.Load(); got != int64(len(text)) {
          t.Errorf("the last release followed %d of %d written bytes", got, len(text))
        }
        requests.Close()
        if status := <-ended; status != 0 {
          t.Errorf("the host ended with status %d", status)
        }
      })
    })
  }

  // 4. A second request before the host idled, and an input that ends before.
  // Only serve loads a Program here.
  for _, c := range []struct {
    host, request string
    run           host
  }{
    {"check-serve", "{", check},
    {"build-serve", "{", build},
    {"transform-serve", `{"nonce":"busy"}`, transform},
    {"serve", `{"file":"src/none.ts"}`, serve},
  } {
    t.Run(c.host+"/busy", func(t *testing.T) {
      root := writeCheckServeProject(t, "export const value = 1;\n")
      synctest.Test(t, func(t *testing.T) {
        output := &slowWriter{delay: 2 * time.Minute}
        var during, after atomic.Int32
        memory := residentmemory.New(func() {
          if output.writing.Load() {
            during.Add(1)
          } else {
            after.Add(1)
          }
        }, time.Minute)

        in, requests := io.Pipe()
        ended := make(chan int, 1)
        go func() { ended <- c.run(in, output, []string{"--cwd", root}, memory) }()
        for range 2 {
          if _, err := io.WriteString(requests, c.request+"\n"); err != nil {
            t.Fatal(err)
          }
        }
        time.Sleep(time.Hour)
        synctest.Wait()
        if during.Load() != 0 || after.Load() != 1 {
          t.Errorf("%d releases ran during an answer and %d after the last one, want 0 and 1", during.Load(), after.Load())
        }
        requests.Close()
        if status := <-ended; status != 0 {
          t.Errorf("the host ended with status %d", status)
        }
      })
    })
    t.Run(c.host+"/ended", func(t *testing.T) {
      root := writeCheckServeProject(t, "export const value = 1;\n")
      synctest.Test(t, func(t *testing.T) {
        var releases atomic.Int32
        memory := residentmemory.New(func() { releases.Add(1) }, time.Hour)
        if status := c.run(strings.NewReader(c.request+"\n"), io.Discard, []string{"--cwd", root}, memory); status != 0 {
          t.Errorf("the host ended with status %d", status)
        }
        time.Sleep(2 * time.Hour)
        synctest.Wait()
        if count := releases.Load(); count != 0 {
          t.Errorf("the ended host released %d times", count)
        }
      })
    })
  }
}

// slowWriter takes delay for each write and tells whether one is under way.
type slowWriter struct {
  delay   time.Duration
  writing atomic.Bool
}

func (w *slowWriter) Write(data []byte) (int, error) {
  w.writing.Store(true)
  defer w.writing.Store(false)
  time.Sleep(w.delay)
  synctest.Wait()
  return len(data), nil
}

// countedWriter keeps what a host wrote and counts its bytes.
type countedWriter struct {
  written atomic.Int64
  mutex   sync.Mutex
  buffer  strings.Builder
}

func (w *countedWriter) Write(data []byte) (int, error) {
  w.mutex.Lock()
  defer w.mutex.Unlock()
  w.written.Add(int64(len(data)))
  return w.buffer.Write(data)
}

func (w *countedWriter) text() string {
  w.mutex.Lock()
  defer w.mutex.Unlock()
  return w.buffer.String()
}
