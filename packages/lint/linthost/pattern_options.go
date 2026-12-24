package linthost

import (
  "encoding/json"
  "fmt"
  "regexp"
)

// validatePatternOptions returns an error for the first of the named options in
// raw that holds no regular expression. An option holds one pattern or an array
// of them. Rules that call it from ValidateOptions refuse such a configuration
// with the reason, where a pattern written for JavaScript, as `a(?!b)`, would
// otherwise be dropped without a word.
//
// It judges patterns only: a payload that is no object and an option without a
// value pass.
func validatePatternOptions(raw json.RawMessage, names ...string) error {
  var options map[string]any
  if json.Unmarshal(raw, &options) != nil {
    return nil
  }
  for _, name := range names {
    patterns, listed := options[name].([]any)
    if !listed {
      patterns = []any{options[name]}
    }
    for _, value := range patterns {
      if value == nil {
        continue
      }
      pattern, ok := value.(string)
      if !ok {
        return fmt.Errorf("option %q must be a string", name)
      }
      if _, err := regexp.Compile(pattern); err != nil {
        return fmt.Errorf("option %q must be a valid Go regular expression (RE2): %w", name, err)
      }
    }
  }
  return nil
}
