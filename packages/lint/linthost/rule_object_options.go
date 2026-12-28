package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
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
  members, err := ruleOptionMembers(raw)
  if err != nil {
    return err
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

// ruleOptionMembers reads the members of an option object. A null is no object.
func ruleOptionMembers(raw json.RawMessage) (map[string]json.RawMessage, error) {
  var members map[string]json.RawMessage
  if json.Unmarshal(raw, &members) != nil || members == nil {
    return nil, errors.New("options must be an object")
  }
  return members, nil
}

// positionalRuleOptions reads the options behind the severity of a rule. The
// configuration hands over one option as it is and several as an array.
func positionalRuleOptions(raw json.RawMessage) ([]json.RawMessage, error) {
  raw = bytes.TrimSpace(raw)
  if len(raw) == 0 {
    return nil, nil
  }
  if raw[0] != '[' {
    return []json.RawMessage{raw}, nil
  }
  // A slice that already held raw would let the first element write over the
  // bytes of Context.Options, which every later node of the file reads.
  var slots []json.RawMessage
  err := json.Unmarshal(raw, &slots)
  return slots, err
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
    const expected = "an array of strings"
    var elements []*string
    if err := ruleOptionValue(&elements, expected)(raw); err != nil {
      return err
    }
    *out = make([]string, len(elements))
    for i, element := range elements {
      if element == nil {
        return errors.New(expected)
      }
      (*out)[i] = *element
    }
    return nil
  }
}

// textOrListOption reads one string or an array of strings. A null is an absent
// value and gives no list.
func textOrListOption(out *[]string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    if string(raw) == "null" {
      *out = nil
      return nil
    }
    var text string
    if textOption(&text)(raw) == nil {
      *out = []string{text}
      return nil
    }
    if textListOption(out)(raw) != nil {
      return errors.New("a string or an array of strings")
    }
    return nil
  }
}

// uniqueTextListOption reads strings that all differ.
func uniqueTextListOption(out *[]string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    const expected = "an array of unique strings"
    var elements []string
    if textListOption(&elements)(raw) != nil {
      return fmt.Errorf(expected)
    }
    for i, element := range elements {
      if slices.Contains(elements[:i], element) {
        return fmt.Errorf(expected+" and must not contain duplicate %q", element)
      }
    }
    *out = elements
    return nil
  }
}

// selectorListOption reads AST selectors that all differ.
func selectorListOption(out *[]*astSelector) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var sources []string
    if err := uniqueTextListOption(&sources)(raw); err != nil {
      return err
    }
    *out = make([]*astSelector, len(sources))
    for i, source := range sources {
      selector, err := parseASTSelector(source)
      if err != nil {
        return fmt.Errorf("an array of valid selectors, but selector %d %q is invalid: %w", i+1, source, err)
      }
      (*out)[i] = selector
    }
    return nil
  }
}

// booleanMapOption reads an object whose values are all booleans.
func booleanMapOption(out *map[string]bool) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    const expected = "an object with boolean values"
    var members map[string]*bool
    if err := ruleOptionValue(&members, expected)(raw); err != nil {
      return err
    }
    *out = make(map[string]bool, len(members))
    for name, member := range members {
      if member == nil {
        return fmt.Errorf(expected)
      }
      (*out)[name] = *member
    }
    return nil
  }
}

// ruleOptionMember is one member of an option object.
type ruleOptionMember struct {
  name  string
  value json.RawMessage
}

// memberListOption reads the members of an object in their written order, which a
// map of Go does not keep. As with JSON.parse, a repeated name keeps its first
// place and takes its last value.
func memberListOption(out *[]ruleOptionMember) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    const expected = "an object"
    decoder := json.NewDecoder(bytes.NewReader(raw))
    if opening, _ := decoder.Token(); opening != json.Delim('{') {
      return errors.New(expected)
    }
    members := []ruleOptionMember{}
    for decoder.More() {
      token, _ := decoder.Token()
      name, _ := token.(string)
      var value json.RawMessage
      if decoder.Decode(&value) != nil {
        return errors.New(expected)
      }
      if known := slices.IndexFunc(members, func(member ruleOptionMember) bool { return member.name == name }); known >= 0 {
        members[known].value = value
      } else {
        members = append(members, ruleOptionMember{name, value})
      }
    }
    *out = members
    return nil
  }
}

// uniquePatternListOption reads patterns that all differ.
func uniquePatternListOption(out *[]*regexp.Regexp) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var patterns []string
    if err := uniqueTextListOption(&patterns)(raw); err != nil {
      return err
    }
    return patternListOption(out)(raw)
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
