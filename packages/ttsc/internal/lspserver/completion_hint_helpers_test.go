package lspserver

func inserts(items []LSPCompletionItem) []string {
  out := []string{}
  for _, item := range items {
    out = append(out, item.Insert)
  }
  return out
}
