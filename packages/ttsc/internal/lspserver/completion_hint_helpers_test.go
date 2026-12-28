package lspserver

func inserts(items []LSPCompletionItem) []string {
  out := []string{}
  for _, item := range items {
    out = append(out, item.Insert)
  }
  return out
}

func equalStrings(a, b []string) bool {
  if len(a) != len(b) {
    return false
  }
  for i := range a {
    if a[i] != b[i] {
      return false
    }
  }
  return true
}
