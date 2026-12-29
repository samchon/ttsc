package lspserver

import (
  "fmt"
  "reflect"
  "testing"
)

// TestResidentQueueGivesWayToAReload verifies the size at which the queue of
// changed names becomes a full reload.
//
// An editor can report any number of files before it asks for an answer. The
// queue keeps at most 1024 names, and an external input takes two of them
// (samchon/ttsc#2877).
//
//  1. Queue 1024 names and require all of them. Queue one more and require a
//     reload without names.
//  2. Add an external input to a queue with room for both of its names, for one
//     and for none.
//  3. Report more than twice the queue beside one external input.
//
// @evidence contracts/testing.md#behavioral-verification The state that the next request takes holds either the exact names or the reload alone.
// @evidence contracts/testing.md#independent-expectations The limit is written out as numbers, and the names are built by the test.
// @evidence contracts/testing.md#distinguishing-cases The rows stand on both sides of the limit, for ordinary names, for each of the two names of an external input and for the batch filter.
// @evidence contracts/testing.md#execution-ownership The unit calls the real queue operations of the source over one record that has no process. Nothing is started or sent.
func TestResidentQueueGivesWayToAReload(t *testing.T) {
  names := func(count int) []string {
    out := make([]string, count)
    for index := range out {
      out[index] = fmt.Sprintf("file:///%d.ts", index)
    }
    return out
  }
  data := "file:///data.txt"
  for _, row := range []struct {
    name            string
    queued, changed []string
    external        []string
    reload          bool
  }{
    {name: "a full queue", queued: names(1024)},
    {name: "one name too many", queued: names(1025), reload: true},
    {name: "room for an external input", queued: names(1022), changed: []string{data}, external: []string{data}},
    {name: "room for one of its names", queued: names(1023), changed: []string{data}, external: []string{data}, reload: true},
    {name: "no room for it", queued: names(1024), changed: []string{data}, external: []string{data}, reload: true},
    {name: "more than two queues beside it", changed: append(names(2049), data), external: []string{data}, reload: true},
  } {
    record := newResidentSidecar()
    source := &NativePluginSource{residents: map[string]*residentSidecar{"plugin": record}}
    if row.queued != nil {
      source.InvalidateResidentPrograms(row.queued...)
    }
    if row.changed != nil {
      source.InvalidateResidentProgramsForOwnedWatchedChanges(row.changed, row.external, nil)
    }
    var changed, external []string
    if !row.reload {
      changed, external = append(append(changed, row.queued...), row.changed...), row.external
    }
    if record.invalidate != row.reload || !reflect.DeepEqual(record.changed, changed) || !reflect.DeepEqual(record.external, external) {
      t.Errorf("%s: reload %t with %d names and %q", row.name, record.invalidate, len(record.changed), record.external)
    }
  }
}
