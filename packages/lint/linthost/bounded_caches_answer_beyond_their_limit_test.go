package linthost

import (
  "encoding/binary"
  "encoding/json"
  "fmt"
  "testing"
)

// TestBoundedCachesAnswerBeyondTheirLimit verifies that a full cache still
// answers when a project needs slightly more entries than it may hold.
//
// Every check asks for its keys in the same order. A cache that emptied itself
// when it was full had lost each key before the next check asked for it, so one
// key past the limit made every request a miss (samchon/ttsc#3605).
//
//  1. Visit 101 keys in the same order ten times, with room for 100. Require the
//     option cache and the general one to compute less than half of the visits.
//  2. Store a kept key again in a full cache. No other entry may leave for it.
//  3. Remember one formatted text more than the editor's store holds. Require
//     every text but one to be known.
//
// @evidence contracts/testing.md#behavioral-verification The caches answer through their own lookups, and the work behind them is counted.
// @evidence contracts/testing.md#independent-expectations 1010 visits of 101 keys with room for 100 leave few that need work. Half is far above what losing one entry at a time costs, and emptying the cache computes every visit.
// @evidence contracts/testing.md#distinguishing-cases The key count stands one above the limit, where emptying costs the most. A repeated key separates a full cache from one that needs room.
// @evidence contracts/testing.md#execution-ownership Caches of the test's own in memory. No file, process or host takes part.
func TestBoundedCachesAnswerBeyondTheirLimit(t *testing.T) {
  const limit, passes = 100, 10
  decoded := 0
  options := newRuleOptionsCache(func(raw json.RawMessage) (string, error) {
    decoded++
    return string(raw), nil
  })
  options.limit = limit
  computed := 0
  bounded := newBoundedMap[int, int](limit)
  for range passes {
    for key := range limit + 1 {
      payload := fmt.Sprint(key)
      if value, err := options.get(json.RawMessage(payload)); err != nil || value != payload {
        t.Fatalf("options %s decoded as %q, %v", payload, value, err)
      }
      if value := bounded.getOrCompute(key, func() int { computed++; return -key }); value != -key {
        t.Fatalf("key %d answered %d", key, value)
      }
    }
  }
  const visits = passes * (limit + 1)
  if decoded >= visits/2 || len(options.entries) > limit {
    t.Errorf("%d visits decoded %d payloads and kept %d", visits, decoded, len(options.entries))
  }
  if computed >= visits/2 || len(bounded.entries) > limit {
    t.Errorf("%d visits computed %d values and kept %d", visits, computed, len(bounded.entries))
  }

  small := newBoundedMap[int, int](2)
  small.set(1, 1)
  small.set(2, 2)
  small.set(2, 3)
  if first, held := small.get(1); !held || first != 1 {
    t.Error("storing a kept key again removed another one")
  }
  if second, _ := small.get(2); second != 3 {
    t.Errorf("the replaced key answers %d", second)
  }

  numbered := func(i int) (text settledFormat) {
    binary.BigEndian.PutUint32(text[:], uint32(i))
    return text
  }
  texts := newSettledFormats()
  for i := range settledFormatsLimit + 1 {
    texts.add(numbered(i))
  }
  known := 0
  for i := range settledFormatsLimit + 1 {
    if texts.holds(numbered(i)) {
      known++
    }
  }
  if known != settledFormatsLimit {
    t.Errorf("the editor's store knows %d of %d texts, want all but one", known, settledFormatsLimit+1)
  }
}
