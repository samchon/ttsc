package evidence

import (
  "testing"
)

/**
 * Verifies the cache is bounded and drops its oldest entry first.
 *
 * A resident host lives for days, and a configuration that rewrites a document
 * under a new digest every cycle would otherwise grow this map without end.
 * Only what the last two rounds did not use is dropped, the oldest first.
 *
 *  1. Store one more document than the limit allows, each in its own round.
 *  2. Assert the first is gone and the last is present.
 *  3. Assert the map never exceeds the limit.
 *  4. Replace one entry more often than the limit, and require its latest
 *     outcome and the entry beside it.
 *
 * @evidence contracts/testing.md#behavioral-verification swaggerCache evicts digest0, retains newest and stays within swaggerCacheLimit. A replacement evicts nothing.
 * @evidence contracts/testing.md#independent-expectations Ordered inserted keys and capacity limit establish retention expectations.
 * @evidence contracts/testing.md#distinguishing-cases Crossing capacity releases the oldest retained payload. As many stores under one key cross nothing.
 * @evidence contracts/testing.md#execution-ownership TestSwaggerCacheIsBoundedAndEvictsTheOldest is a selectable native Go unit entry. It stores swaggerCacheLimit+1 entries into an isolated swaggerCache and looks them up in-process; no consumer, Node process, native build or product host is started.
 */
func TestSwaggerCacheIsBoundedAndEvictsTheOldest(t *testing.T) {
  cache := newSwaggerCache()
  cache.rounds = &checkRounds{}
  for index := 0; index <= swaggerCacheLimit; index++ {
    cache.rounds.begin("project")
    cache.store(
      "digest-"+decimal(index),
      swaggerDocumentOutcome{
        Operations: []swaggerOperation{{Method: "get", Path: "/" + decimal(index)}},
      },
    )
  }
  if _, hit := cache.lookup("digest-0"); hit {
    t.Fatal("the oldest entry must be evicted once the limit is passed")
  }
  if _, hit := cache.lookup("digest-" + decimal(swaggerCacheLimit)); !hit {
    t.Fatal("the newest entry must be kept")
  }
  if len(cache.entries) > swaggerCacheLimit {
    t.Fatalf("the cache must stay bounded, got %d entries", len(cache.entries))
  }

  cache = newSwaggerCache()
  cache.store("beside", swaggerDocumentOutcome{})
  for index := range swaggerCacheLimit + 1 {
    cache.store("edited", swaggerDocumentOutcome{Problem: decimal(index)})
  }
  if _, hit := cache.lookup("beside"); !hit {
    t.Fatal("a replaced entry must not evict another one")
  }
  if latest, _ := cache.lookup("edited"); latest.Problem != decimal(swaggerCacheLimit) {
    t.Fatalf("the latest outcome must be kept, got %q", latest.Problem)
  }
}
