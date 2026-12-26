package lspserver

import (
  "runtime"
  "slices"
  "strconv"
  "testing"
)

// TestResidentScopedBatchesBoundTemporaryStorage checks routing before a
// watched batch reaches the pending queues.
//
//  1. Send large batches to one owner, no owners, unknown owners and all owners.
//  2. Measure allocation after preparing the inputs and check late deliveries.
//  3. Repeat a full owner's names and overlap reordered external and ordinary lists.
//
// @evidence contracts/testing.md#behavioral-verification The production invalidator selects real sidecar queues and preserves order even after one owner overflows.
// @evidence contracts/testing.md#independent-expectations The byte ceiling is the size of one 65536-element string slice on a 64-bit host. Literal names and counts specify the expected queues.
// @evidence contracts/testing.md#distinguishing-cases Equal input sizes require one, both or neither resident to reload. Missing and nil owners, empty scopes, unregistered keys and source overrides yield distinct deliveries.
// @evidence contracts/testing.md#execution-ownership This Go unit supplies two plugin descriptors, sidecars and URI strings. It reads allocation counters and pending state without starting a daemon.
func TestResidentScopedBatchesBoundTemporaryStorage(t *testing.T) {
  first := NativeLSPPluginEntry{Name: "first", Binary: "first"}
  second := NativeLSPPluginEntry{Name: "second", Binary: "second"}
  a, b := pluginKey(first), pluginKey(second)
  source := &NativePluginSource{plugins: []NativeLSPPluginEntry{first, second}}
  uris := make([]string, 65536)
  for i := range uris {
    uris[i] = "file:///data%20files/" + strconv.Itoa(i) + ".md"
  }
  last := uris[len(uris)-1]
  owners := make(map[string][]string, len(uris))
  measure := func(name string, names []string) {
    t.Helper()
    var before, after runtime.MemStats
    runtime.ReadMemStats(&before)
    source.InvalidateResidentProgramsForOwnedWatchedChanges(names, names, owners)
    runtime.ReadMemStats(&after)
    if used := after.TotalAlloc - before.TotalAlloc; used > 1<<20 {
      t.Errorf("oversized scoped routing allocation: %d bytes for %s", used, name)
    }
  }
  for _, tc := range []struct {
    name   string
    scope  []string
    reload bool
  }{
    {"single", []string{a, a}, true},
    {"empty", []string{}, false},
    {"unknown", []string{"unknown"}, false},
    {"broadcast", nil, true},
  } {
    for _, uri := range uris {
      owners[uri] = tc.scope
    }
    owners[last] = []string{b, b}
    owner, sibling := newResidentSidecar(), newResidentSidecar()
    source.residents = map[string]*residentSidecar{a: owner, b: sibling}
    if tc.name == "unknown" {
      source.residents["unknown"] = newResidentSidecar()
    }
    measure(tc.name, uris)
    if unregistered := source.residents["unknown"]; unregistered != nil &&
      (unregistered.invalidate || len(unregistered.changed)+len(unregistered.external) != 0) {
      t.Error("a resident without a plugin accepted scoped changes")
    }
    if owner.invalidate != tc.reload || len(owner.changed)+len(owner.external) != 0 {
      t.Errorf("%s: first queue reload=%t changed=%d external=%d", tc.name, owner.invalidate, len(owner.changed), len(owner.external))
    }
    if tc.scope == nil {
      if !sibling.invalidate || len(sibling.changed)+len(sibling.external) != 0 {
        t.Error("broadcast overflow left the sibling incremental")
      }
    } else if sibling.invalidate || !slices.Equal(sibling.changed, []string{last}) || !slices.Equal(sibling.external, []string{last}) {
      t.Errorf("%s: sibling lost its final scoped name or received unrelated changes", tc.name)
    }
  }

  owner, sibling := newResidentSidecar(), newResidentSidecar()
  source.residents = map[string]*residentSidecar{a: owner, b: sibling}
  full := make([]string, 512)
  for i := range full {
    full[i] = uris[i] + "?version=1"
    owners[full[i]] = []string{a, a}
  }
  measure("repeated", slices.Repeat(full, 128))
  if owner.invalidate || !slices.Equal(owner.changed, full) || !slices.Equal(owner.external, full) {
    t.Error("repeated owner keys or names overflowed an exact-capacity queue")
  }
  if sibling.invalidate || sibling.changedSet != nil || sibling.externalSet != nil {
    t.Error("an unrelated sibling was touched")
  }

  const (
    ordinary = "file:///ordinary.ts"
    next     = "file:///next.ts"
    missing  = "file:///missing.md"
    shared   = "file:///shared.md"
    escaped  = "file:///shared.%74s"
    query    = "file:///shared.JSON?version=1.md"
    remote   = "https://example.com/other.ts"
  )
  for _, uri := range uris {
    owners[uri] = []string{}
  }
  owners[ordinary] = []string{a}
  owners[shared] = nil
  owners[escaped] = []string{}
  owners[query] = []string{a}
  owners[remote] = []string{a}
  owners[last] = []string{b, b}
  external := append([]string{last}, uris...)
  external = append(external, missing, shared, escaped, query, remote, missing)
  changed := slices.Clone(uris)
  slices.Reverse(changed)
  changed = append(changed, ordinary, uris[0], last, missing, next, ordinary, shared, shared)
  source.InvalidateResidentProgramsForOwnedWatchedChanges(changed, external, owners)
  if !owner.invalidate || owner.changedSet != nil || owner.externalSet != nil {
    t.Error("the first new name did not release the full owner's queues")
  }
  if sibling.invalidate ||
    !slices.Equal(sibling.changed, []string{ordinary, next, last, missing, shared, escaped, query}) ||
    !slices.Equal(sibling.external, []string{last, missing, shared, escaped, query}) {
    t.Error("reordered overlap changed ordinary, scoped or broadcast delivery order")
  }

  owner, sibling = newResidentSidecar(), newResidentSidecar()
  source.residents = map[string]*residentSidecar{a: owner, b: sibling}
  source.InvalidateResidentProgramsForOwnedWatchedChanges(uris[:1023], []string{last}, owners)
  if owner.invalidate || !slices.Equal(owner.changed, uris[:1023]) || len(owner.external) != 0 ||
    !sibling.invalidate || len(sibling.changed)+len(sibling.external) != 0 {
    t.Error("one external name should exhaust only its owner's last free slot")
  }
}
