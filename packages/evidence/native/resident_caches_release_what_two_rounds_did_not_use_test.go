package evidence

import "testing"

/**
 * Verifies a cache beyond its limit releases what two rounds did not use.
 *
 * A round is one pass over the projects of the process. Entries of the last two
 * stay, so memory follows the inputs in use and not every input ever seen.
 *
 *  1. Fill a cache beyond its limit in one round of two projects.
 *  2. Use a part of the entries in two later rounds, and add one.
 *  3. Let rounds pass that never ask this cache, and add one again.
 *
 * @evidence contracts/testing.md#behavioral-verification The case drives lruCache and checkRounds as graphRule.Check does, and compares the keys that stay.
 * @evidence contracts/testing.md#independent-expectations The keys that stay are written out from the order of use, which the case alone decides.
 * @evidence contracts/testing.md#distinguishing-cases Two projects of one round are not two rounds. An entry of the previous round stays while an older one leaves. Rounds that did not use the cache make nothing older, and a cache within its limit releases nothing.
 * @evidence contracts/testing.md#execution-ownership TestResidentCachesReleaseWhatTwoRoundsDidNotUse is a Go unit entry in the native package. It owns its cache and its count of rounds.
 */
func TestResidentCachesReleaseWhatTwoRoundsDidNotUse(t *testing.T) {
  rounds := &checkRounds{}
  cache := newLRUCache[string, int](2)
  cache.rounds = rounds
  check := func(project string, keys string) {
    rounds.begin(project)
    for _, key := range keys {
      cache.putIfAbsent(string(key), 0)
    }
  }
  expect := func(step string, want string) {
    t.Helper()
    if len(cache.entries) != len(want) {
      t.Errorf("%s: %d entries stay, want %q", step, len(cache.entries), want)
    }
    for _, key := range want {
      if _, held := cache.entries[string(key)]; !held {
        t.Errorf("%s: %q left", step, key)
      }
    }
  }
  check("one", "abc")
  check("two", "de")
  expect("one round of two projects", "abcde")
  check("one", "ab")
  expect("without a new entry", "abcde")
  check("one", "a")
  check("one", "f")
  expect("the second round after", "af")

  check("one", "af")
  for range 3 {
    check("one", "")
  }
  check("one", "g")
  expect("rounds without a use", "afg")
}
