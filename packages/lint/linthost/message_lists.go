package linthost

import "strings"

// disjunctionOf lists alternatives in a message: "a", "a or b", "a, b, or c", as
// `Intl.ListFormat("en-US", {type: "disjunction"})` does upstream.
func disjunctionOf(items []string) string {
  switch len(items) {
  case 0:
    return ""
  case 1:
    return items[0]
  case 2:
    return items[0] + " or " + items[1]
  default:
    return strings.Join(items[:len(items)-1], ", ") + ", or " + items[len(items)-1]
  }
}

// backtickedDisjunctionOf is disjunctionOf with each item in backticks.
func backtickedDisjunctionOf(items []string) string {
  return disjunctionOf(quoteEach(items, "`"))
}

// quoteEach puts quote before and behind each item.
func quoteEach(items []string, quote string) []string {
  quoted := make([]string, len(items))
  for index, item := range items {
    quoted[index] = quote + item + quote
  }
  return quoted
}
