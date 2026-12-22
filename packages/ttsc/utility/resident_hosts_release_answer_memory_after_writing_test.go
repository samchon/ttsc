package utility

import (
  "encoding/json"
  "io"
  "strings"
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
//  1. Run each host over a project with an idle period that a write outlasts,
//     and send it one request.
//  2. Read its answer, and leave its input open.
//  3. Require a release that began after the whole answer was written.
//  4. Send two requests at once to a host whose answers outlast the idle period,
//     on a clock of its own. Require no release during an answer and one after
//     the last.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckServe, RunBuildServe, RunTransformServe and RunServe answer over their own streams through the releaser they really schedule, whose release records how much the host had written.
// @evidence contracts/testing.md#independent-expectations The answer read from the stream gives the byte count a release after it must have seen; it is not taken from the releaser.
// @evidence contracts/testing.md#distinguishing-cases Each host owns its request loop, so each must schedule its own release: a host that schedules none, or only before it writes, never records a release at the answer's length, and one that does not announce a request releases during its answer. The residentmemory unit owns the idle period and the return of memory to the OS.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files and in-process pipes. It replaces the hosts' releaser for its duration, so its cases do not run in parallel.
func TestResidentHostsReleaseAnswerMemoryAfterWriting(t *testing.T) {
  for _, c := range []struct {
    host, main, answer string
    request            map[string]any
    run                func(in io.Reader, out io.Writer, args []string) int
  }{
    {host: "check-serve", main: "export const value: number = 'text';\n", request: map[string]any{}, answer: "2322", run: RunCheckServe},
    {host: "build-serve", main: "export const value: number = 'text';\n", request: map[string]any{}, answer: "2322", run: RunBuildServe},
    {
      host: "transform-serve", main: "export const value = 1;\n", request: map[string]any{"nonce": "release", "args": []string{"--cwd"}}, answer: `"ttscTransformServe"`,
      run: func(in io.Reader, out io.Writer, _ []string) int { return RunTransformServe(in, out, io.Discard, nil) },
    },
    {host: "serve", main: "export const value = 1;\n", request: map[string]any{"file": "src/main.ts"}, answer: `"found":true`, run: RunServe},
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
      output := &countedWriter{lines: make(chan string, 64)}
      releases := make(chan int64, 64)
      original := newAnswerMemory
      newAnswerMemory = func() *residentmemory.Releaser {
        return residentmemory.New(func() { releases <- output.written.Load() }, time.Millisecond)
      }
      defer func() { newAnswerMemory = original }()

      // 1. One request.
      in, requests := io.Pipe()
      ended := make(chan int, 1)
      go func() { ended <- c.run(in, output, []string{"--cwd", root}) }()
      defer func() {
        requests.Close()
        if status := <-ended; status != 0 {
          t.Errorf("the host ended with status %d", status)
        }
      }()
      if _, err := io.WriteString(requests, string(request)+"\n"); err != nil {
        t.Fatal(err)
      }

      // 2. Its answer.
      timeout := time.After(30 * time.Second)
      answered := int64(0)
      for found := false; !found; {
        select {
        case text := <-output.lines:
          answered += int64(len(text))
          found = strings.Contains(text, c.answer)
        case <-timeout:
          t.Fatalf("no answer with %s", c.answer)
        }
      }

      // 3. A release that follows it, on a host whose input is still open.
      for {
        select {
        case written := <-releases:
          if written >= answered {
            return
          }
        case <-timeout:
          t.Fatal("the idle host released nothing after its answer")
        }
      }
    })
  }

  // 4. A second request before the host idled. Only serve loads a Program here.
  for _, c := range []struct {
    host, request string
    run           func(in io.Reader, out io.Writer, args []string) int
  }{
    {"check-serve", "{", RunCheckServe},
    {"build-serve", "{", RunBuildServe},
    {"transform-serve", `{"nonce":"busy"}`, func(in io.Reader, out io.Writer, _ []string) int { return RunTransformServe(in, out, io.Discard, nil) }},
    {"serve", `{"file":"src/none.ts"}`, RunServe},
  } {
    t.Run(c.host+"/busy", func(t *testing.T) {
      root := writeCheckServeProject(t, "export const value = 1;\n")
      synctest.Test(t, func(t *testing.T) {
        output := &slowWriter{delay: 2 * time.Minute}
        var during, after atomic.Int32
        original := newAnswerMemory
        newAnswerMemory = func() *residentmemory.Releaser {
          return residentmemory.New(func() {
            if output.writing.Load() {
              during.Add(1)
            } else {
              after.Add(1)
            }
          }, time.Minute)
        }
        defer func() { newAnswerMemory = original }()

        in, requests := io.Pipe()
        ended := make(chan int, 1)
        go func() { ended <- c.run(in, output, []string{"--cwd", root}) }()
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
  return len(data), nil
}

// countedWriter passes on each write and counts the bytes written so far.
type countedWriter struct {
  written atomic.Int64
  lines   chan string
}

func (w *countedWriter) Write(data []byte) (int, error) {
  w.written.Add(int64(len(data)))
  w.lines <- string(data)
  return len(data), nil
}
