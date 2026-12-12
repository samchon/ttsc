package evidence

import (
  "container/list"
  "sync"
)

// lruCache is a bounded, thread-safe least-recently-used cache shared by
// resident evidence caches. Values carry their own key (extracted via keyOf)
// so eviction deletes from entries without wrapping each element in another
// heap allocation.
type lruCache[K comparable, V any] struct {
  mutex   sync.Mutex
  limit   int
  entries map[K]*list.Element
  order   *list.List
  keyOf   func(V) K
}

func newLRUCache[K comparable, V any](limit int, defaultLimit int, keyOf func(V) K) lruCache[K, V] {
  if limit <= 0 {
    limit = defaultLimit
  }
  return lruCache[K, V]{
    limit:   limit,
    entries: map[K]*list.Element{},
    order:   list.New(),
    keyOf:   keyOf,
  }
}

func (cache *lruCache[K, V]) get(key K) (V, bool) {
  var zero V
  if cache == nil {
    return zero, false
  }
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  return cache.getLocked(key)
}

func (cache *lruCache[K, V]) getLocked(key K) (V, bool) {
  var zero V
  element, hit := cache.entries[key]
  if !hit {
    return zero, false
  }
  cache.order.MoveToBack(element)
  return element.Value.(V), true
}

// putLocked inserts or replaces key while the caller holds cache.mutex.
func (cache *lruCache[K, V]) putLocked(key K, value V) {
  if element, exists := cache.entries[key]; exists {
    element.Value = value
    cache.order.MoveToBack(element)
    return
  }
  if cache.order.Len() >= cache.limit {
    if oldest := cache.order.Front(); oldest != nil {
      cache.order.Remove(oldest)
      delete(cache.entries, cache.keyOf(oldest.Value.(V)))
    }
  }
  cache.entries[key] = cache.order.PushBack(value)
}

// putIfAbsent stores value only if key is not already present, returning the
// surviving entry (existing on a race, otherwise value).
func (cache *lruCache[K, V]) putIfAbsent(key K, value V) V {
  cache.mutex.Lock()
  defer cache.mutex.Unlock()
  if existing, hit := cache.getLocked(key); hit {
    return existing
  }
  cache.putLocked(key, value)
  return value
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
