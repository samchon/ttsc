package driver

import (
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestCompilationSnapshotEncodesEachTextOnce verifies that a stage writes its
// document without a copy of the source texts, and what a reader accepts.
//
// Each text was copied out of its own encoding and the whole document once more
// before it was written (samchon/ttsc#2795).
//
//  1. Save a large text several times: the cheapest save allocates less than
//     one copy of it.
//  2. Open the document of that text and of one that is not UTF-8: both texts
//     arrive unchanged, the stage that wrote them still holds them, and a longer
//     unfinished document beside it adds nothing.
//  3. Open a document with an unknown encoding and with a damaged text: both
//     are refused.
//
// @evidence contracts/testing.md#behavioral-verification The production view saves to and opens real documents, and the runtime counts the allocated bytes.
// @evidence contracts/testing.md#independent-expectations One copy needs the length of the text, and the authored texts state what arrives.
// @evidence contracts/testing.md#distinguishing-cases A text JSON can hold and one it cannot stand beside two documents no stage writes.
// @evidence contracts/testing.md#execution-ownership In-package sequential Go unit, so no parallel test allocates meanwhile; it starts no process.
func TestCompilationSnapshotEncodesEachTextOnce(t *testing.T) {
  const size = 4 << 20
  document := filepath.Join(t.TempDir(), "inputs.json")
  large, broken := strings.Repeat("x", size), "// \xff\x80\n"
  disk := newLinkedDisk("/project")
  view := emptySnapshot(disk, "stage")
  view.path = document
  view.data.Reads["/large.ts"] = compilationSnapshotRead{Text: large, OK: true}
  cheapest := uint64(1 << 62)
  // An early save grows the encoder's pooled buffer, and a collection can drop
  // it again.
  for range 10 {
    view.dirty = true
    var before, after runtime.MemStats
    runtime.ReadMemStats(&before)
    if err := view.save(); err != nil {
      t.Fatal(err)
    }
    runtime.ReadMemStats(&after)
    cheapest = min(cheapest, after.TotalAlloc-before.TotalAlloc)
  }
  if cheapest >= size {
    t.Errorf("a text of %d bytes allocated %d bytes", size, cheapest)
  }

  view.data.Reads["/broken.ts"] = compilationSnapshotRead{Text: broken, OK: true}
  view.dirty = true
  // A stage that ended while it wrote left a longer file behind.
  if err := os.WriteFile(document+".next", []byte(strings.Repeat("]", size+1<<10)), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := view.save(); err != nil {
    t.Fatal(err)
  }
  next, err := openCompilationSnapshot(disk, document)
  if err != nil {
    t.Fatal(err)
  }
  // Stages compare their recorded reads, so a trace of the encoding would part
  // two that read the same text.
  if !maps.Equal(view.data.Reads, next.data.Reads) {
    t.Error("the reader records other reads than the stage that wrote them")
  }
  for _, stage := range []*compilationSnapshotFS{view, next} {
    for file, want := range map[string]string{"/large.ts": large, "/broken.ts": broken} {
      if text, ok := stage.ReadFile(shimtspath.RootedFilePath(file)); !ok || text != want {
        t.Errorf("%s arrived with %d bytes, found=%t, want %d", file, len(text), ok, len(want))
      }
    }
  }

  for name, read := range map[string]string{
    "an unknown encoding": `{"text":"","ok":true,"encoding":"utf-16"}`,
    "a damaged text":      `{"text":"!","ok":true,"encoding":"base64"}`,
  } {
    text := `{"version":1,"id":"stage","reads":{"/a.ts":` + read + `},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`
    if err := os.WriteFile(document, []byte(text), 0o600); err != nil {
      t.Fatal(err)
    }
    if _, err := openCompilationSnapshot(disk, document); err == nil {
      t.Errorf("%s was accepted", name)
    }
  }
}
