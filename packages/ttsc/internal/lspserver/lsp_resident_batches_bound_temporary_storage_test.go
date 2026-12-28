package lspserver

import (
  "runtime"
  "slices"
  "strconv"
  "testing"
)

// TestResidentBatchesBoundTemporaryStorage verifies that a notification cannot
// make a queue reserve memory for every URI before discarding the batch.
//
//  1. Send repeated and distinct URIs through all three broadcast routes.
//  2. Check the pending changes and allocation after the input is built.
//  3. Fill both lists exactly, repeat one URI and then add one new name.
//  4. Overflow one owner and verify its sibling keeps only the shared names.
//
// @evidence contracts/testing.md#behavioral-verification All three invalidation entry points feed real resident queues under the normal pending lock.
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
    for _, route := range []string{"direct", "ordinary", "external"} {
      residents := map[string]*residentSidecar{"a": newResidentSidecar(), "b": newResidentSidecar()}
      source := &NativePluginSource{residents: residents}
      var before, after runtime.MemStats
      runtime.ReadMemStats(&before)
      switch route {
      case "ordinary":
        source.InvalidateResidentProgramsForOwnedWatchedChanges(uris, nil, nil)
      case "external":
        source.InvalidateResidentProgramsForOwnedWatchedChanges(uris, uris, nil)
      case "direct":
        source.InvalidateResidentPrograms(uris...)
      }
      runtime.ReadMemStats(&after)
      if used := after.TotalAlloc - before.TotalAlloc; used > 1<<20 {
        t.Errorf("oversized queue allocation: %d bytes, distinct=%t route=%s", used, distinct, route)
      }
      for _, sc := range residents {
        if distinct {
          if !sc.invalidate || len(sc.changed)+len(sc.external) != 0 {
            t.Error("overflow kept an incremental request")
          }
        } else if sc.invalidate || len(sc.changed) != 1 || sc.changed[0] != uris[0] {
          t.Error("duplicates did not keep exactly one change")
        } else if route == "external" && (len(sc.external) != 1 || sc.external[0] != uris[0]) {
          t.Error("the repeated external change lost its classification")
        }
      }
    }
  }

  sc := newResidentSidecar()
  source := &NativePluginSource{residents: map[string]*residentSidecar{"a": sc}}
  source.InvalidateResidentProgramsForOwnedWatchedChanges(uris[:512], uris[:512], nil)
  source.InvalidateResidentProgramsForOwnedWatchedChanges(uris[:1], uris[:1], nil)
  if sc.invalidate || len(sc.changed) != 512 || len(sc.external) != 512 {
    t.Fatal("a duplicate at capacity dropped pending changes")
  }
  source.InvalidateResidentPrograms(uris[512])
  if !sc.invalidate || sc.changed != nil || sc.external != nil || sc.changedSet != nil || sc.externalSet != nil {
    t.Error("overflow did not release both queues")
  }

  owner := NativeLSPPluginEntry{Name: "owner", Binary: "owner"}
  key := pluginKey(owner)
  first, sibling := newResidentSidecar(), newResidentSidecar()
  source = &NativePluginSource{
    plugins:   []NativeLSPPluginEntry{owner},
    residents: map[string]*residentSidecar{key: first, "sibling": sibling},
  }
  source.InvalidateResidentProgramsForOwnedWatchedChanges(nil, nil, nil)
  owners := map[string][]string{}
  external := []string{"file:///shared.md"}
  for i := range 512 {
    uri := "file:///" + strconv.Itoa(i) + ".md"
    owners[uri] = []string{key}
    external = append(external, uri)
  }
  source.InvalidateResidentProgramsForOwnedWatchedChanges([]string{uris[0], external[1], uris[0]}, external, owners)
  if !first.invalidate || sibling.invalidate {
    t.Error("only the owner should reload")
  }
  if !slices.Equal(sibling.changed, []string{uris[0], external[0]}) || !slices.Equal(sibling.external, external[:1]) {
    t.Error("scoped overflow lost or reordered the shared changes")
  }
}
