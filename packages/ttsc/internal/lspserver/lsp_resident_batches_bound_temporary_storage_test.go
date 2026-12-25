package lspserver

import (
  "runtime"
  "strconv"
  "testing"
)

// TestResidentBatchesBoundTemporaryStorage verifies that a notification cannot
// make a queue reserve memory for every URI before discarding the batch.
//
//  1. Send repeated and distinct URIs to an editor and a watched-file queue.
//  2. Check the pending changes and allocation after the input is built.
//  3. Fill both lists exactly, repeat one URI and then add one new name.
//
// @evidence contracts/testing.md#behavioral-verification Both invalidation entry points feed real resident queues under the normal pending lock.
// @evidence contracts/testing.md#independent-expectations The allocation ceiling is smaller than two copies of the input slice and far above the cost of two queues of 1024 names.
// @evidence contracts/testing.md#distinguishing-cases Equal raw counts yield one queued name or a reload. A duplicate at capacity must preserve both lists.
// @evidence contracts/testing.md#execution-ownership The unit supplies its own residents and URI strings and reads allocation counters without starting a daemon.
func TestResidentBatchesBoundTemporaryStorage(t *testing.T) {
  uris := make([]string, 65536)
  for _, distinct := range []bool{false, true} {
    for i := range uris {
      uris[i] = "file:///one.ts"
      if distinct {
        uris[i] = "file:///" + strconv.Itoa(i) + ".ts"
      }
    }
    for _, watched := range []bool{false, true} {
      residents := map[string]*residentSidecar{"a": newResidentSidecar(), "b": newResidentSidecar()}
      source := &NativePluginSource{residents: residents}
      var before, after runtime.MemStats
      runtime.ReadMemStats(&before)
      if watched {
        source.InvalidateResidentProgramsForWatchedChanges(uris, nil)
      } else {
        source.InvalidateResidentPrograms(uris...)
      }
      runtime.ReadMemStats(&after)
      if used := after.TotalAlloc - before.TotalAlloc; used > 1<<20 {
        t.Errorf("oversized queue allocation: %d bytes, distinct=%t watched=%t", used, distinct, watched)
      }
      for _, sc := range residents {
        if distinct {
          if !sc.invalidate || len(sc.changed)+len(sc.external) != 0 {
            t.Error("overflow kept an incremental request")
          }
        } else if sc.invalidate || len(sc.changed) != 1 || sc.changed[0] != uris[0] {
          t.Error("duplicates did not keep exactly one change")
        }
      }
    }
  }

  sc := newResidentSidecar()
  source := &NativePluginSource{residents: map[string]*residentSidecar{"a": sc}}
  source.InvalidateResidentProgramsForWatchedChanges(uris[:512], uris[:512])
  source.InvalidateResidentProgramsForWatchedChanges(uris[:1], uris[:1])
  if sc.invalidate || len(sc.changed) != 512 || len(sc.external) != 512 {
    t.Fatal("a duplicate at capacity dropped pending changes")
  }
  source.InvalidateResidentPrograms(uris[512])
  if !sc.invalidate || sc.changed != nil || sc.external != nil || sc.changedSet != nil || sc.externalSet != nil {
    t.Error("overflow did not release both queues")
  }
}
