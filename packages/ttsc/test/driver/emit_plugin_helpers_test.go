package driver_test

import (
  "sort"
)

func sortedStringKeys(m map[string]string) []string {
  out := make([]string, 0, len(m))
  for key := range m {
    out = append(out, key)
  }
  sort.Strings(out)
  return out
}
