package main

import (
  "bufio"
  "io"
  "os"
  "sync/atomic"
  "testing"
  "testing/synctest"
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
//  2. End the input within the idle period of an answer: no release runs, however
//     long the wait.
//
// @evidence contracts/testing.md#behavioral-verification The real request loop loads a project and answers over pipes. The supplied release function records its call and whether the answer had been written by then.
// @evidence contracts/testing.md#independent-expectations One answered request owes one release after its answer. A release left behind at the end of the input runs when its period passes, and is counted.
// @evidence contracts/testing.md#distinguishing-cases An idle server with open input releases, and a server whose input ended does not. A project that fails to load answers through another path and schedules a release too. The residentmemory unit owns the idle period and the cancellation by a request.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the loop and the compiler session run in a synctest bubble, so the period costs no time, and no native binary starts.
func TestServeReleasesAnswerMemoryOnceIdle(t *testing.T) {
  root := graphSessionFixture(t)
  synctest.Test(t, func(t *testing.T) { verifyIdleServer(t, root) })
}

func verifyIdleServer(t *testing.T, root string) {
  serve := func(tsconfig string, memory *residentmemory.Releaser, output io.Writer) (io.WriteCloser, <-chan int) {
    input, requests := io.Pipe()
    exited := make(chan int, 1)
    go func() {
      server := command{stdin: input, stdout: output, stderr: os.Stderr}
      exited <- server.serveSnapshotRequests(root, tsconfig, nil, sourceServeHost(), driver.LoadProgramOptions{}, memory)
    }()
    return requests, exited
  }
  exit := func(requests io.Closer, exited <-chan int) {
    t.Helper()
    _ = requests.Close()
    if code := <-exited; code != 0 {
      t.Fatalf("the server exited with %d", code)
    }
  }

  // 1. The idle server.
  for _, tsconfig := range []string{"tsconfig.json", "missing.json"} {
    var written atomic.Bool
    released := make(chan bool, 8)
    memory := residentmemory.New(func() { released <- written.Load() }, time.Minute)
    requests, exited := serve(tsconfig, memory, writerFunc(func(data []byte) (int, error) {
      written.Store(true)
      return len(data), nil
    }))
    if _, err := io.WriteString(requests, "{\"id\":1}\n"); err != nil {
      t.Fatal(err)
    }
    time.Sleep(time.Hour)
    synctest.Wait()
    if len(released) != 1 {
      t.Fatalf("%s: one answer led to %d releases", tsconfig, len(released))
    }
    if !<-released {
      t.Fatalf("%s: a release ran before the answer was written", tsconfig)
    }
    exit(requests, exited)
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
  time.Sleep(2 * time.Hour)
  synctest.Wait()
  if count := releases.Load(); count != 0 {
    t.Fatalf("the exited server released %d times", count)
  }
}

type writerFunc func(data []byte) (int, error)

func (write writerFunc) Write(data []byte) (int, error) { return write(data) }
