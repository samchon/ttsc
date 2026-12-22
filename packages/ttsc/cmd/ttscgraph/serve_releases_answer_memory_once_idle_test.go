package main

import (
  "bufio"
  "io"
  "sync/atomic"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestServeReleasesAnswerMemoryOnceIdle verifies the server returns the garbage
// of an answer after writing it, and never holds its exit for that.
//
// The server idles for most of an editor session, and an idle process does not
// allocate, so nothing else collects what its last load and answer left
// (samchon/ttsc#2329).
//
//  1. Send one request and keep the input open: one release follows the answer.
//  2. With an idle period that never passes, end the input after an answer: no
//     release runs and none stays scheduled.
//
// @evidence contracts/testing.md#behavioral-verification The real request loop loads a project and answers over pipes. The supplied release function records its call and whether the answer had been written by then.
// @evidence contracts/testing.md#independent-expectations One answered request owes one release after its answer. Wait returns only when nothing is scheduled, so a release left behind at the end of the input fails by the test's deadline.
// @evidence contracts/testing.md#distinguishing-cases An idle server with open input releases, and a server whose input ended does not. A project that fails to load answers through another path and schedules a release too. The residentmemory unit owns the idle period and the cancellation by a request.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the loop, the compiler session and the timer run in this process, and no native binary starts.
func TestServeReleasesAnswerMemoryOnceIdle(t *testing.T) {
  const patience = 30 * time.Second
  serve := func(tsconfig string, memory *residentmemory.Releaser, output io.Writer) (io.WriteCloser, <-chan int) {
    root := graphSessionFixture(t)
    input, requests := io.Pipe()
    exited := make(chan int, 1)
    go func() {
      exited <- serveSnapshotRequests(input, output, root, tsconfig, nil, sourceSnapshotPublisher{}, driver.LoadProgramOptions{}, memory)
    }()
    return requests, exited
  }
  exit := func(requests io.Closer, exited <-chan int) {
    t.Helper()
    _ = requests.Close()
    select {
    case code := <-exited:
      if code != 0 {
        t.Fatalf("the server exited with %d", code)
      }
    case <-time.After(patience):
      t.Fatal("the server did not exit at the end of its input")
    }
  }

  // 1. The idle server.
  for _, tsconfig := range []string{"tsconfig.json", "missing.json"} {
    var written atomic.Bool
    released := make(chan bool, 8)
    memory := residentmemory.New(func() { released <- written.Load() }, time.Millisecond)
    requests, exited := serve(tsconfig, memory, writerFunc(func(data []byte) (int, error) {
      written.Store(true)
      return len(data), nil
    }))
    if _, err := io.WriteString(requests, "{\"id\":1}\n"); err != nil {
      t.Fatal(err)
    }
    select {
    case after := <-released:
      if !after {
        t.Fatalf("%s: a release ran before the answer was written", tsconfig)
      }
    case <-time.After(patience):
      t.Fatalf("%s: the idle server released nothing", tsconfig)
    }
    exit(requests, exited)
    memory.Wait()
    if len(released) != 0 {
      t.Fatalf("%s: one answer led to %d releases", tsconfig, 1+len(released))
    }
  }

  // 2. The server whose input ends.
  var releases atomic.Int64
  memory := residentmemory.New(func() { releases.Add(1) }, time.Hour)
  answers, output := io.Pipe()
  requests, exited := serve("missing.json", memory, output)
  if _, err := io.WriteString(requests, "{\"id\":1}\n"); err != nil {
    t.Fatal(err)
  }
  if _, err := bufio.NewReader(answers).ReadString('\n'); err != nil {
    t.Fatal(err)
  }
  exit(requests, exited)
  waited := make(chan struct{})
  go func() {
    memory.Wait()
    close(waited)
  }()
  select {
  case <-waited:
  case <-time.After(patience):
    t.Fatal("the exited server left a release scheduled")
  }
  if count := releases.Load(); count != 0 {
    t.Fatalf("the exited server released %d times", count)
  }
}

type writerFunc func(data []byte) (int, error)

func (write writerFunc) Write(data []byte) (int, error) { return write(data) }
