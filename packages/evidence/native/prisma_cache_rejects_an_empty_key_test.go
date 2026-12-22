package evidence

import (
  "testing"
)

/**
 * Verifies an empty key never enters or leaves the cache, and that the oldest of
 * seventeen schemas does.
 *
 * An empty digest is what an unreadable set produces, so admitting one would
 * give every unreadable set the same key — and the first such set's outcome
 * would then answer for every later one.
 *
 *  1. Store an outcome under an empty key.
 *  2. Assert it cannot be looked up.
 *  3. Fill the cache, store one key again, and store one schema more.
 *
 * @evidence contracts/testing.md#behavioral-verification prismaCache refuses lookup for a stored empty key, keeps the first outcome of a key, and holds sixteen schemas.
 * @evidence contracts/testing.md#independent-expectations Empty content identity means unavailable proof under the cache contract. The bound is the literal sixteen, and every outcome carries its own index.
 * @evidence contracts/testing.md#distinguishing-cases Unreadable inputs must not share an anonymous entry. Sixteen schemas all stay, and the seventeenth drops the first alone.
 * @evidence contracts/testing.md#execution-ownership TestPrismaCacheRejectsAnEmptyKey is one native Go unit entry in this file. The repository runner selects it in its unit population and calls the rule/parser/cache owner in the shared Go test process; authored inventories or fixture files establish inputs without installing a consumer or starting a product host.
 */
func TestPrismaCacheRejectsAnEmptyKey(t *testing.T) {
  cache := newPrismaCache()
  cache.store("", prismaSetOutcome{Models: []prismaModel{{Name: "Sale"}}})
  if _, hit := cache.lookup(""); hit {
    t.Fatal("an unreadable set must not share one cache entry with every other")
  }

  // A key stored again keeps its age, so the seventeenth schema drops the first.
  for index := range 16 {
    cache.store("digest-"+decimal(index), prismaSetOutcome{Problem: decimal(index)})
  }
  cache.store("digest-0", prismaSetOutcome{Problem: "again"})
  if outcome, hit := cache.lookup("digest-0"); !hit || outcome.Problem != "0" {
    t.Fatalf("sixteen schemas must stay as stored: %+v %t", outcome, hit)
  }
  cache.store("digest-16", prismaSetOutcome{Problem: "16"})
  for index := range 17 {
    outcome, hit := cache.lookup("digest-" + decimal(index))
    if hit != (index != 0) || hit && outcome.Problem != decimal(index) {
      t.Errorf("digest-%d after the seventeenth schema: %+v %t", index, outcome, hit)
    }
  }
}
