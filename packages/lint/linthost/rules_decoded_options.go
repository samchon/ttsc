package linthost

import (
  "encoding/json"
  "errors"
  "fmt"
  "reflect"
  "slices"
  "strings"
)

// validate returns why the rules of this cache cannot use a payload. A rule
// whose options are data only returns it from ValidateOptions, because Check
// would go on with the defaults and say nothing.
//
// An option that is null counts as absent. An entry of a list that is null has
// no such reading, and the decoder would turn it into an empty string.
func (c *ruleOptionsCache[T]) validate(raw json.RawMessage) error {
  if _, err := c.get(raw); err != nil {
    return describeOptionError(err)
  }
  var payload any
  if json.Unmarshal(raw, &payload) == nil && holdsNullEntry(payload) {
    return errors.New("a list cannot hold null")
  }
  return nil
}

func holdsNullEntry(value any) bool {
  switch value := value.(type) {
  case []any:
    return slices.Contains(value, nil) || slices.ContainsFunc(value, holdsNullEntry)
  case map[string]any:
    for _, member := range value {
      if holdsNullEntry(member) {
        return true
      }
    }
  }
  return false
}

// describeOptionError names the option of a decoding error as the configuration
// spells it. The decoder names the Go field and type.
func describeOptionError(err error) error {
  var mismatch *json.UnmarshalTypeError
  if !errors.As(err, &mismatch) {
    return err
  }
  want := "an object"
  switch mismatch.Type.Kind() {
  case reflect.Bool:
    want = "a boolean"
  case reflect.String:
    want = "a string"
  case reflect.Slice:
    want = "an array"
  case reflect.Float64:
    want = "a number"
  }
  if mismatch.Field == "" {
    return fmt.Errorf("the options must be %s, not %s", want, mismatch.Value)
  }
  return fmt.Errorf("option %q must be %s, not %s", mismatch.Field, want, mismatch.Value)
}

// validateOptionChoice refuses a value outside the choices of an option. Nil and
// a nil *string stand for an absent option and pass. An empty string is a value.
func validateOptionChoice(option string, value any, choices ...any) error {
  if text, ok := value.(*string); ok {
    if text == nil {
      return nil
    }
    value = *text
  }
  if value == nil || reflect.TypeOf(value).Comparable() && slices.Contains(choices, value) {
    return nil
  }
  spelled := make([]string, 0, len(choices))
  for _, choice := range choices {
    text, _ := json.Marshal(choice)
    spelled = append(spelled, string(text))
  }
  return fmt.Errorf("option %q must be one of %s", option, strings.Join(spelled, ", "))
}
