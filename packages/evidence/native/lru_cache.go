package evidence

import (
  "container/list"
  "sync"
)

// lruCache is the thread-safe cache of a resident process. It releases the least
// recently used entries beyond its limit, but none that its last two rounds
// used.
//
// Every Check asks for the inputs of its project in one order. A cache that
// holds one entry less than that would release each of them just before its next
// use and never answer again, so the limit bounds only what no recent round
// asked for (samchon/ttsc#3587).
type lruCache[K comparable, V any] struct {
  mutex   sync.Mutex
  limit   int
  entries map[K]*list.Element
  order   *list.List
  // rounds counts the passes of the process, and seen is the last one that used
  // this cache. round counts those alone: a pass that answers without this cache
  // makes nothing in it older.
  rounds *checkRounds
  seen   uint64
  round  uint64
}

type lruEntry[K comparable, V any] struct {
  key   K
  value V
  round uint64
}

func newLRUCache[K comparable, V any](limit int, rounds ...*checkRounds) lruCache[K, V] {
  var clock *checkRounds
  if len(rounds) > 0 {
    clock = rounds[0]
  }
  return lruCache[K, V]{
    limit:   max(1, limit),
    entries: map[K]*list.Element{},
    order:   list.New(),
    rounds:  clock,
  }
}

func (cache *lruCache[K, V]) get(key K) (V, bool) {
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  return cache.getLocked(key)
}

func (cache *lruCache[K, V]) getLocked(key K) (V, bool) {
  element, hit := cache.entries[key]
  if !hit {
    var zero V
    return zero, false
  }
  return cache.useLocked(element).value, true
}

// useLocked makes an entry the most recent one of the current round.
func (cache *lruCache[K, V]) useLocked(element *list.Element) *lruEntry[K, V] {
  entry := element.Value.(*lruEntry[K, V])
  entry.round = cache.roundLocked()
  cache.order.MoveToBack(element)
  return entry
}

func (cache *lruCache[K, V]) roundLocked() uint64 {
  if cache.rounds == nil {
    return cache.round
  }
  if number := cache.rounds.current(); number != cache.seen {
    cache.seen = number
    cache.round++
  }
  return cache.round
}

// put inserts or replaces the value of key.
func (cache *lruCache[K, V]) put(key K, value V) {
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  cache.putLocked(key, value)
}

func (cache *lruCache[K, V]) putLocked(key K, value V) {
  if element, exists := cache.entries[key]; exists {
    cache.useLocked(element).value = value
    return
  }
  round := cache.roundLocked()
  for cache.order.Len() >= cache.limit {
    oldest := cache.order.Front()
    entry := oldest.Value.(*lruEntry[K, V])
    if entry.round+1 >= round {
      break
    }
    cache.order.Remove(oldest)
    delete(cache.entries, entry.key)
  }
  cache.entries[key] = cache.order.PushBack(&lruEntry[K, V]{key: key, value: value, round: round})
}

// putIfAbsent stores value only if key is not already present, returning the
// surviving entry (existing on a race, otherwise value).
func (cache *lruCache[K, V]) putIfAbsent(key K, value V) V {
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  return cache.getOrCreateLocked(key, func() V { return value })
}

// getOrCreateLocked returns the entry for key or creates, inserts, and returns
// a new one while the caller holds cache.mutex.
func (cache *lruCache[K, V]) getOrCreateLocked(key K, create func() V) V {
  if existing, hit := cache.getLocked(key); hit {
    return existing
  }
  value := create()
  cache.putLocked(key, value)
  return value
}
