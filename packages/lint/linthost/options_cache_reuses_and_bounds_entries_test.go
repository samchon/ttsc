package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "sync"
  "sync/atomic"
  "testing"
)

// TestOptionsCacheReusesAndBoundsEntries verifies that ruleOptionsCache and
// boundedMap deduplicate equivalent inputs safely under concurrency and bound
// retained memory on overflow without altering decoded values or errors.
//
//  1. Decode empty, valid non-empty, and malformed JSON payloads concurrently.
//  2. Assert empty payloads parse once and distinct payloads isolate results.
//  3. Ask three times through one Context while the shared entries are emptied, and
//     once through a second cache, and require one lookup and separate values.
//  4. Exceed the cache limit and verify retained entries stay bounded and valid.
//
// @evidence contracts/testing.md#behavioral-verification Exercises ruleOptionsCache.get, getForContext and boundedMap.getOrCompute directly across concurrent callers and overflow transitions.
// @evidence contracts/testing.md#independent-expectations JSON parsing semantics and bounded cardinality (<= limit) independently define the decoded value, error preservation and maximum retained entry count.
// @evidence contracts/testing.md#distinguishing-cases Covers empty default fast path, valid non-empty hit/miss, malformed error retention, repeated requests of one Context, two caches over one Context, concurrent reads/writes and overflow eviction.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test exercising the cache primitives directly without filesystem, compiler or host setup.
func TestOptionsCacheReusesAndBoundsEntries(t *testing.T) {
  var emptyParses atomic.Int64
  var payloadParses atomic.Int64
  errMalformed := errors.New("malformed option")

  cache := newRuleOptionsCache(func(raw json.RawMessage) (int, error) {
    if len(raw) == 0 {
      emptyParses.Add(1)
      return 42, nil
    }
    payloadParses.Add(1)
    var obj struct {
      Value int `json:"value"`
    }
    if err := json.Unmarshal(raw, &obj); err != nil {
      return 0, errMalformed
    }
    return obj.Value, nil
  })
  cache.limit = 4

  const workers = 16
  var wg sync.WaitGroup
  start := make(chan struct{})
  for range workers {
    wg.Add(1)
    go func() {
      defer wg.Done()
      <-start
      if v, err := cache.get(nil); err != nil || v != 42 {
        t.Errorf("empty get: got (%d, %v), want (42, nil)", v, err)
      }
      if v, err := cache.getForContext(&Context{Options: json.RawMessage(`{"value":7}`)}); err != nil || v != 7 {
        t.Errorf("valid get: got (%d, %v), want (7, nil)", v, err)
      }
      if v, err := cache.get(json.RawMessage(`{bad`)); !errors.Is(err, errMalformed) || v != 0 {
        t.Errorf("malformed get: got (%d, %v), want (0, errMalformed)", v, err)
      }
    }()
  }
  close(start)
  wg.Wait()

  if got := emptyParses.Load(); got != 1 {
    t.Fatalf("empty payload parsed %d times, want 1", got)
  }
  beforeWarm := payloadParses.Load()
  if v, err := cache.get(json.RawMessage(`{"value":7}`)); err != nil || v != 7 {
    t.Fatalf("warm valid get: got (%d, %v), want (7, nil)", v, err)
  }
  if v, err := cache.get(json.RawMessage(`{bad`)); !errors.Is(err, errMalformed) || v != 0 {
    t.Fatalf("warm malformed get: got (%d, %v), want (0, errMalformed)", v, err)
  }
  if got := payloadParses.Load(); got != beforeWarm {
    t.Fatalf("warm lookups re-parsed options: before=%d after=%d", beforeWarm, got)
  }

  // A rule asks at every node. Emptying the shared entries shows whether a later
  // request of the same Context went back to them.
  bound := &Context{Options: json.RawMessage(`{"value":7}`)}
  other := newRuleOptionsCache(func(json.RawMessage) (int, error) { return 9, nil })
  for range 3 {
    if v, err := cache.getForContext(bound); err != nil || v != 7 {
      t.Fatalf("bound get: got (%d, %v), want (7, nil)", v, err)
    }
    clear(cache.entries)
  }
  if got := payloadParses.Load(); got != beforeWarm {
    t.Fatalf("one Context decoded its options again: before=%d after=%d", beforeWarm, got)
  }
  if v, err := other.getForContext(bound); err != nil || v != 9 {
    t.Fatalf("a second cache read the first one's value: got (%d, %v), want (9, nil)", v, err)
  }

  for i := range 10 {
    raw := json.RawMessage(fmt.Sprintf(`{"value":%d}`, i+100))
    if v, err := cache.get(raw); err != nil || v != i+100 {
      t.Fatalf("overflow get %d: got (%d, %v), want (%d, nil)", i, v, err, i+100)
    }
  }
  cache.mu.RLock()
  retained := len(cache.entries)
  cache.mu.RUnlock()
  if retained > cache.limit {
    t.Fatalf("cache retained %d entries, exceeds limit %d", retained, cache.limit)
  }

  bm := newBoundedMap[int, string](3)
  var computes atomic.Int64
  for i := range 6 {
    got := bm.getOrCompute(i, func() string {
      computes.Add(1)
      return fmt.Sprintf("v%d", i)
    })
    if got != fmt.Sprintf("v%d", i) {
      t.Fatalf("boundedMap[%d] = %q, want v%d", i, got, i)
    }
  }
  bm.mu.RLock()
  bmLen := len(bm.entries)
  bm.mu.RUnlock()
  if bmLen > 3 {
    t.Fatalf("boundedMap retained %d entries, exceeds limit 3", bmLen)
  }
}
