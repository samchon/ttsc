package linthost

import (
  "bufio"
  "bytes"
  "io"
  "os"
  "os/exec"
  "strings"
  "sync"
  "testing"
  "time"
)

// TestCheckServeReleasesAnswerMemoryAfterWriting verifies the resident lint
// host returns an answer's garbage to the OS once it idles after writing that
// answer, while it stays resident (#2017).
//
// An idle host kept the heap its last check grew to, and a workspace watch
// keeps one host per plugin and project, so the watch ran out of memory before
// its first build. A release before the answer is written would delay it.
//
//  1. Start the check-serve host as a child process that traces its garbage
//     collections, and send it one cycle.
//  2. Read the answer: the host has forced no collection yet.
//  3. Keep its input open and wait: the idle host forces a collection, the
//     release that returns its heap to the OS.
//
// @evidence contracts/testing.md#behavioral-verification The test binary re-executes itself as the host, runCheckServeWithIO serves a cycle over a temporary project through the child's standard streams, and the Go runtime's own collection trace on its standard error is read back.
// @evidence contracts/testing.md#independent-expectations The runtime marks a collection the program asked for "(forced)"; a host that keeps its heap between watch cycles asks for none, and one that releases asks for one after its answer.
// @evidence contracts/testing.md#distinguishing-cases A host without a release never forces a collection, and a release before the answer shows in the trace before the answer arrives; the residentmemory unit owns the idle period and the cancellation by a request.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary files; the child process isolates the trace from collections other tests force, and no native binary starts.
func TestCheckServeReleasesAnswerMemoryAfterWriting(t *testing.T) {
  if root := os.Getenv("TTSC_ANSWER_RELEASE_TEST_ROOT"); root != "" {
    os.Exit(runCheckServeWithIO(os.Stdin, os.Stdout, io.Discard,
      []string{"--cwd", root, "--plugins-json", os.Getenv("TTSC_ANSWER_RELEASE_TEST_PLUGINS")}))
  }
  root := seedLintProject(t, "var legacy = 1;\nJSON.stringify(legacy);\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  command := exec.Command(os.Args[0], "-test.run=^TestCheckServeReleasesAnswerMemoryAfterWriting$")
  command.Env = append(os.Environ(),
    "TTSC_ANSWER_RELEASE_TEST_ROOT="+root,
    "TTSC_ANSWER_RELEASE_TEST_PLUGINS="+lintManifest(t),
    "GODEBUG=gctrace=1",
  )
  trace := &collectionTrace{}
  command.Stderr = trace
  in, err := command.StdinPipe()
  if err != nil {
    t.Fatal(err)
  }
  out, err := command.StdoutPipe()
  if err != nil {
    t.Fatal(err)
  }
  if err := command.Start(); err != nil {
    t.Fatal(err)
  }
  defer func() {
    in.Close()
    command.Wait()
  }()

  // 1. One cycle.
  if _, err := io.WriteString(in, "{}\n"); err != nil {
    t.Fatal(err)
  }

  // 2. The answer comes before any release.
  answer, err := bufio.NewReader(out).ReadString('\n')
  if err != nil {
    t.Fatalf("no answer: %v: %s", err, trace.text())
  }
  if !strings.Contains(answer, "no-var") {
    t.Fatalf("answer misses the rule's finding: %s", answer)
  }
  if trace.forced() {
    t.Fatalf("the host forced a collection before its answer arrived:\n%s", trace.text())
  }

  // 3. The idle, still-resident host releases.
  deadline := time.Now().Add(30 * time.Second)
  for !trace.forced() {
    if time.Now().After(deadline) {
      t.Fatalf("the idle host forced no collection within 30s of its answer:\n%s", trace.text())
    }
    time.Sleep(50 * time.Millisecond)
  }
}

// collectionTrace keeps a child's standard error, where GODEBUG=gctrace=1
// writes one line per garbage collection.
type collectionTrace struct {
  mutex  sync.Mutex
  buffer bytes.Buffer
}

func (c *collectionTrace) Write(data []byte) (int, error) {
  c.mutex.Lock()
  defer c.mutex.Unlock()
  return c.buffer.Write(data)
}

func (c *collectionTrace) text() string {
  c.mutex.Lock()
  defer c.mutex.Unlock()
  return c.buffer.String()
}

// forced reports whether a collection the program asked for has finished.
func (c *collectionTrace) forced() bool {
  return strings.Contains(c.text(), "(forced)")
}
