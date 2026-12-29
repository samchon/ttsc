package linthost

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "maps"
  "regexp"
  "slices"
  "strings"
)

// readRuleObject hands each member of a rule's option object to the reader of
// its name. An empty payload has no member. A name without a reader and a value
// that its reader refuses are errors. Every error is a *ruleOptionError.
func readRuleObject(raw json.RawMessage, readers map[string]func(json.RawMessage) error) error {
  return readRuleMembers(raw, readers, func(name string) string { return name })
}

// readRuleObjectInAnyCase is readRuleObject for an object whose names count in
// any letter case. The exact spelling goes before another one of the same name.
func readRuleObjectInAnyCase(raw json.RawMessage, readers map[string]func(json.RawMessage) error) error {
  return readRuleMembers(raw, readers, func(name string) string {
    for option := range readers {
      if strings.EqualFold(option, name) {
        return option
      }
    }
    return name
  })
}

func readRuleMembers(
  raw json.RawMessage,
  readers map[string]func(json.RawMessage) error,
  optionOf func(name string) string,
) error {
  if len(raw) == 0 {
    return nil
  }
  members, err := ruleOptionMembers(raw)
  if err != nil {
    return err
  }
  names := slices.Sorted(maps.Keys(members))
  for _, name := range names {
    if readers[optionOf(name)] == nil {
      return &ruleOptionError{name: name, unknown: true}
    }
  }
  for _, name := range names {
    option := optionOf(name)
    if option != name && members[option] != nil {
      continue
    }
    if err := readers[option](members[name]); err != nil {
      return &ruleOptionError{name: option, cause: err}
    }
  }
  return nil
}

// ruleOptionError tells why an option object is refused. Its text is the common
// one, and a rule with words of its own reads the parts.
type ruleOptionError struct {
  // name is the refused option. It is empty when the payload is no object.
  name    string
  unknown bool
  // cause is what the reader of the option answered, or the error of the
  // decoder for a payload that is no object.
  cause error
}

func (e *ruleOptionError) Error() string {
  if e.unknown {
    return fmt.Sprintf("unknown option %q", e.name)
  }
  if e.name == "" {
    return "options must be an object"
  }
  if entry, isEntry := e.cause.(*listEntryError); isEntry {
    return fmt.Sprintf("option %q%s", e.name, entry)
  }
  return fmt.Sprintf("option %q must be %s", e.name, e.cause)
}

func (e *ruleOptionError) Unwrap() error { return e.cause }

// ruleOptionMembers reads the members of an option object. A null is no object.
func ruleOptionMembers(raw json.RawMessage) (map[string]json.RawMessage, error) {
  var members map[string]json.RawMessage
  if err := json.Unmarshal(raw, &members); err != nil || members == nil {
    return nil, &ruleOptionError{cause: err}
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

// optionMismatch says what a value must be.
type optionMismatch struct {
  expected string
  // cause is the error of the decoder. A null has none.
  cause error
}

func (e *optionMismatch) Error() string { return e.expected }
func (e *optionMismatch) Unwrap() error { return e.cause }

// withDecoderCause appends to text what the decoder said about the value that a
// reader refused, if it said anything.
func withDecoderCause(text string, refused error) error {
  var cause error
  switch refused := refused.(type) {
  case *optionMismatch:
    cause = refused.cause
  case *listEntryError:
    cause = refused.cause
  }
  if cause != nil {
    return fmt.Errorf("%s: %w", text, cause)
  }
  return errors.New(text)
}

// ruleOptionValue reads a value of one JSON type into out. A null is no value of
// the type, unless nullIsAbsent takes it first.
func ruleOptionValue[T any](out *T, expected string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var value *T
    if err := json.Unmarshal(raw, &value); err != nil || value == nil {
      return &optionMismatch{expected: expected, cause: err}
    }
    *out = *value
    return nil
  }
}

// optionsUnlessNull returns no payload for a null, for a rule that then goes on
// with its defaults. ruleOptionMembers refuses the null of any other rule.
func optionsUnlessNull(raw json.RawMessage) json.RawMessage {
  if string(raw) == "null" {
    return nil
  }
  return raw
}

// nullIsAbsent leaves what read writes to as it is for a null.
func nullIsAbsent(read func(json.RawMessage) error) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    if raw = optionsUnlessNull(raw); raw == nil {
      return nil
    }
    return read(raw)
  }
}

// withoutNullEntries hands a list to read without the entries that are null. An
// error names the place of an entry in the whole list.
func withoutNullEntries(read func(json.RawMessage) error) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var entries []json.RawMessage
    if json.Unmarshal(raw, &entries) != nil || entries == nil {
      return read(raw)
    }
    present, places := []json.RawMessage{}, []int{}
    for place, entry := range entries {
      if string(entry) != "null" {
        present, places = append(present, entry), append(places, place)
      }
    }
    list, _ := json.Marshal(present)
    err := read(list)
    if refused, isEntry := err.(*listEntryError); isEntry {
      refused.index = places[refused.index]
    }
    return err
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

// listEntryError refuses one entry of a list. Its text goes on behind the name of
// the option.
type listEntryError struct {
  index   int
  value   string
  problem listEntryProblem
  // cause says why the value is no string or not valid.
  cause error
}

type listEntryProblem int

const (
  listEntryIsNoText listEntryProblem = iota
  listEntryIsDuplicate
  listEntryIsInvalid
)

func (e *listEntryError) Error() string {
  switch e.problem {
  case listEntryIsDuplicate:
    return fmt.Sprintf(" contains duplicate value %q", e.value)
  case listEntryIsInvalid:
    return fmt.Sprintf("[%d] must be a valid regular expression: %s", e.index, e.cause)
  }
  return fmt.Sprintf("[%d] must be a string", e.index)
}

func (e *listEntryError) Unwrap() error { return e.cause }

func textListOption(out *[]string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var entries []json.RawMessage
    if err := ruleOptionValue(&entries, "an array of strings")(raw); err != nil {
      return err
    }
    *out = make([]string, len(entries))
    for i, entry := range entries {
      if err := textOption(&(*out)[i])(entry); err != nil {
        return &listEntryError{index: i, cause: errors.Unwrap(err)}
      }
    }
    return nil
  }
}

// textOrListOption reads one string or an array of strings. A null is an absent
// value and gives no list, and one within the array is no entry.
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
    if withoutNullEntries(textListOption(out))(raw) != nil {
      return errors.New("a string or an array of strings")
    }
    return nil
  }
}

// uniqueTextListOption reads strings that all differ.
func uniqueTextListOption(out *[]string) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var entries []string
    if err := textListOption(&entries)(raw); err != nil {
      return err
    }
    for i, entry := range entries {
      if slices.Contains(entries[:i], entry) {
        return &listEntryError{index: i, value: entry, problem: listEntryIsDuplicate}
      }
    }
    *out = entries
    return nil
  }
}

// compiledListOption reads strings that all differ and compiles each of them.
func compiledListOption[T any](out *[]T, compile func(source string) (T, error)) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var sources []string
    if err := uniqueTextListOption(&sources)(raw); err != nil {
      return err
    }
    *out = make([]T, len(sources))
    for i, source := range sources {
      compiled, err := compile(source)
      if err != nil {
        return &listEntryError{index: i, value: source, problem: listEntryIsInvalid, cause: err}
      }
      (*out)[i] = compiled
    }
    return nil
  }
}

// selectorListOption reads AST selectors that all differ.
func selectorListOption(out *[]*astSelector) func(json.RawMessage) error {
  return compiledListOption(out, parseASTSelector)
}

// uniquePatternListOption reads patterns in the RE2 syntax of Go that all differ.
func uniquePatternListOption(out *[]*regexp.Regexp) func(json.RawMessage) error {
  return compiledListOption(out, regexp.Compile)
}

// describeUniqueList words what selectorListOption or uniqueTextListOption
// refused for the rules that put their own name into the text. option is the
// option as the rule calls it.
func describeUniqueList(rule, option string, refused error) error {
  text := rule + " " + option + " must be an array of unique strings"
  entry, isEntry := refused.(*listEntryError)
  switch {
  case !isEntry:
    return errors.New(text)
  case entry.problem == listEntryIsDuplicate:
    return fmt.Errorf("%s %s must not contain duplicate %q", rule, option, entry.value)
  case entry.problem == listEntryIsInvalid:
    return fmt.Errorf("%s selector %d %q is invalid: %w", rule, entry.index+1, entry.value, entry.cause)
  }
  return withDecoderCause(text, entry)
}

// booleanMapOption reads an object whose values are all booleans. A member that
// is null counts as absent.
func booleanMapOption(out *map[string]bool) func(json.RawMessage) error {
  return func(raw json.RawMessage) error {
    var members map[string]*bool
    if err := ruleOptionValue(&members, "an object with boolean values")(raw); err != nil {
      return err
    }
    *out = make(map[string]bool, len(members))
    for name, member := range members {
      if member != nil {
        (*out)[name] = *member
      }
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
