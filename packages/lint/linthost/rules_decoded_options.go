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
func (c *ruleOptionsCache[T]) validate(raw json.RawMessage) error {
  _, err := c.get(raw)
  return describeOptionError(err)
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
  case reflect.Int:
    want = "a whole number"
  }
  if mismatch.Field == "" {
    return fmt.Errorf("the options must be %s, not %s", want, mismatch.Value)
  }
  return fmt.Errorf("option %q must be %s, not %s", mismatch.Field, want, mismatch.Value)
}

// validateOptionChoice refuses a value outside the choices of an option. An
// option without a value passes.
func validateOptionChoice(option string, value any, choices ...any) error {
  if value == nil || value == "" || reflect.TypeOf(value).Comparable() && slices.Contains(choices, value) {
    return nil
  }
  spelled := make([]string, 0, len(choices))
  for _, choice := range choices {
    text, _ := json.Marshal(choice)
    spelled = append(spelled, string(text))
  }
  return fmt.Errorf("option %q must be one of %s", option, strings.Join(spelled, ", "))
}
