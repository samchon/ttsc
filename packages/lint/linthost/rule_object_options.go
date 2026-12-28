package linthost

import (
  "encoding/json"
  "fmt"
  "maps"
  "regexp"
  "slices"
)

// readRuleObject hands each member of a rule's option object to the reader of
// its name. An empty payload has no member. A name without a reader and a value
// that its reader refuses are errors, so that no part of a configuration is
// dropped without a word.
func readRuleObject(raw json.RawMessage, readers map[string]func(json.RawMessage) error) error {
  if len(raw) == 0 {
    return nil
  }
  var members map[string]json.RawMessage
  if json.Unmarshal(raw, &members) != nil || members == nil {
    return fmt.Errorf("options must be an object")
  }
  for _, name := range slices.Sorted(maps.Keys(members)) {
    read := readers[name]
    if read == nil {
      return fmt.Errorf("unknown option %q", name)
    }
    if err := read(members[name]); err != nil {
      return fmt.Errorf("option %q must be %w", name, err)
    }
  }
  return nil
}

// ruleOptionValue reads a value of one JSON type into out. An element of a list
// that is `null` is no value of the type either.
func ruleOptionValue[T any](out *T, expected string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var value *T
    if json.Unmarshal(raw, &value) != nil || value == nil {
      return fmt.Errorf("%s", expected)
    }
    *out = *value
    return nil
  }
}

func booleanOption(out *bool) func(json.RawMessage) error {
  return ruleOptionValue(out, "a boolean")
}

func textOption(out *string) func(json.RawMessage) error {
  return ruleOptionValue(out, "a string")
}

// integerOption reads an integer that is not below least.
func integerOption(out *int, least int) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    expected := fmt.Sprintf("an integer of at least %d", least)
    var value int
    if err := ruleOptionValue(&value, expected)(raw); err != nil || value < least {
      return fmt.Errorf("%s", expected)
    }
    *out = value
    return nil
  }
}

func textListOption(out *[]string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var elements []*string
    if err := ruleOptionValue(&elements, "a list of strings")(raw); err != nil {
      return err
    }
    *out = make([]string, len(elements))
    for i, element := range elements {
      if element == nil {
        return fmt.Errorf("a list of strings")
      }
      (*out)[i] = *element
    }
    return nil
  }
}

// patternListOption reads patterns in the RE2 syntax of Go.
func patternListOption(out *[]*regexp.Regexp) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var patterns []string
    if err := textListOption(&patterns)(raw); err != nil {
      return err
    }
    *out = make([]*regexp.Regexp, len(patterns))
    for i, pattern := range patterns {
      compiled, err := regexp.Compile(pattern)
      if err != nil {
        return fmt.Errorf("a list of valid Go regular expressions (RE2): %w", err)
      }
      (*out)[i] = compiled
    }
    return nil
  }
}
