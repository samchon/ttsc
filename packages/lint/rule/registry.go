package rule

type ruleRegistry[T any] struct {
  entries []T
}

func (r *ruleRegistry[T]) register(item T, nilMessage string) {
  if any(item) == nil {
    panic(nilMessage)
  }
  r.entries = append(r.entries, item)
}

func (r *ruleRegistry[T]) registered() []T {
  out := make([]T, len(r.entries))
  copy(out, r.entries)
  return out
}
