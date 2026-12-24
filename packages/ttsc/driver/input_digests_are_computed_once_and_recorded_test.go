package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/bundled"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestInputDigestsAreComputedOnceAndRecorded verifies that a text is digested
// only for an input the record keeps, and once for all replays of one graph.
//
// Every importer replays its resolutions below an observer of its own, and each
// digested the same manifests again. The bundled libraries are read by every
// load and never recorded (samchon/ttsc#2782).
//
//  1. Read one file through two observers over the texts of one graph, and
//     through one over the disk: the first two hold the same digest, the third
//     an equal one of its own.
//  2. Read a bundled library: its text arrives without a digest or a record.
//
// @evidence contracts/testing.md#behavioral-verification The observers read a disk in memory and the library embedded in the binary.
// @evidence contracts/testing.md#independent-expectations One shared pointer proves one digest, and an observer over the disk states its value.
// @evidence contracts/testing.md#distinguishing-cases A shared and an unshared read, and a recorded and an unrecorded file stand beside each other.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a disk in memory; it starts no process.
func TestInputDigestsAreComputedOnceAndRecorded(t *testing.T) {
  t.Parallel()
  root := shimtspath.NormalizePath(t.TempDir())
  disk := bundled.WrapFS(newLinkedDisk(root))
  texts := &replayedTexts{FS: disk, reads: map[shimtspath.RootedFilePath]replayedText{}}
  file := shimtspath.RootedFilePath(root + "/b.ts")
  read := func(observer *inputObservationFS) *TransformInputReadObservation {
    t.Helper()
    if text, ok := observer.ReadFile(file); !ok || text != "b" {
      t.Fatalf("read %q %v", text, ok)
    }
    return observer.observations[observer.observationKey(string(file))].proof.ReadFile
  }
  first, second, alone := read(newInputObservationFS(texts)), read(newInputObservationFS(texts)), read(newInputObservationFS(disk))
  if first != second {
    t.Error("two replays of one graph digested the same file")
  }
  if first == alone || first.Hash == "" || *first != *alone {
    t.Errorf("the shared digest is %+v, the disk's %+v", *first, *alone)
  }

  library := shimtspath.RootedFilePath(string(bundled.LibPath()) + "/lib.es5.d.ts")
  if text, observation := readObserved(disk, library); text == "" || !observation.OK || observation.Hash != "" {
    t.Errorf("a library of %d bytes was read as %+v", len(text), *observation)
  }
  observer := newInputObservationFS(disk)
  if text, ok := observer.ReadFile(library); !ok || text == "" || len(observer.observedPaths()) != 0 {
    t.Errorf("a library of %d bytes, found=%t, left the record %v", len(text), ok, observer.observedPaths())
  }
}
