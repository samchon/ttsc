package evidence

import (
  "encoding/json"
  "fmt"
  "runtime"
  "testing"
)

/**
 * Verifies the memory of the file rules does not grow with what a resident host
 * has already dropped.
 *
 * A host replaces a source with each edit, and each entry of a dropped source
 * would stay for its life. Options come from a file that can change as often.
 *
 * 1. Remember two sources, drop one and reach the limit.
 * 2. Remember another source and require the held ones alone.
 * 3. Decode more options than the memo holds and require its limit.
 *
 * @evidence contracts/testing.md#behavioral-verification fileRuleCleanCache.update runs on a cache of its own with a limit of two, and documentedOptionsCache.decode runs on a memo of its own.
 * @evidence contracts/testing.md#independent-expectations One source of three is dropped before the sweep, so two entries stay. The last options are always held, since their file is the one that asked.
 * @evidence contracts/testing.md#distinguishing-cases The held source keeps its state through the sweep, so forgetting everything fails. An answer is right whether its entry stayed or left.
 * @evidence contracts/testing.md#execution-ownership TestFileRuleMemoryForgetsWhatNoFileHolds is a Go unit entry. It collects its own garbage once and starts nothing.
 */
func TestFileRuleMemoryForgetsWhatNoFileHolds(t *testing.T) {
  cache := newFileRuleCleanCache()
  cache.limit = 2
  held := parseTestSourceFile(t, "src/Held.ts", "export interface Held {}\n")
  cache.markTodoClean(held)
  func() { cache.markTodoClean(parseTestSourceFile(t, "src/Dropped.ts", "export interface Dropped {}\n")) }()
  runtime.GC()
  if len(cache.entries) != 2 {
    t.Fatalf("%d entries before the sweep", len(cache.entries))
  }
  added := parseTestSourceFile(t, "src/Added.ts", "export interface Added {}\n")
  cache.markTodoClean(added)
  if len(cache.entries) != 2 || !cache.isTodoClean(held) || !cache.isTodoClean(added) {
    t.Errorf("%d entries after the sweep, held %t, added %t", len(cache.entries), cache.isTodoClean(held), cache.isTodoClean(added))
  }

  memo := newDocumentedOptionsCache()
  for index := range documentedOptionsCacheLimit + 3 {
    raw := json.RawMessage(fmt.Sprintf(`{"symbol":"type"}%*s`, index, ""))
    if selected, problems := memo.decode(raw); len(problems) != 0 || !selected.contains("type") || selected.contains("function") {
      t.Fatalf("options %d select %v with %v", index, selected, problems)
    }
    if _, remembered := memo.entries[string(raw)]; !remembered || len(memo.entries) > documentedOptionsCacheLimit {
      t.Fatalf("options %d: remembered %t among %d", index, remembered, len(memo.entries))
    }
  }
}
