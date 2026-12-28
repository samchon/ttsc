// unicorn/numeric-separators-style: `_` makes a long number readable when its
// groups are the ones a reader expects, and misleads when they are not, as in
// `1_2345`.
//
// The rule writes each numeric and bigint literal with groups of one length and
// reports the literal that differs, also one without any `_`. A decimal number
// has groups of three from five digits on, a binary and an octal one groups of
// four, and a hexadecimal one groups of two, the bytes. The digits of an
// integer and of an exponent group from the right, those of a fraction from the
// left. Options set each length and each minimum of digits, and leave literals
// without a separator alone. A number that starts with a zero before another
// digit, as `0777`, may hold no separator. A literal that is no number, as `1e`,
// has no groups.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/numeric-separators-style.md
package linthost

import (
  "encoding/json"
  "fmt"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNumericSeparatorsStyle struct{ optionsRule }

// unicornDigitGroups is the style of one kind of number.
type unicornDigitGroups struct {
  onlySeparated bool
  minimumDigits int
  groupLength   int
}

type unicornNumericSeparatorsStyleOptions struct {
  binary, octal, hexadecimal, number unicornDigitGroups
}

var unicornNumericSeparatorsStyleOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (unicornNumericSeparatorsStyleOptions, error) {
  options := unicornNumericSeparatorsStyleOptions{
    binary:      unicornDigitGroups{groupLength: 4},
    octal:       unicornDigitGroups{groupLength: 4},
    hexadecimal: unicornDigitGroups{groupLength: 2},
    number:      unicornDigitGroups{minimumDigits: 5, groupLength: 3},
  }
  kinds := map[string]*unicornDigitGroups{
    "binary": &options.binary, "octal": &options.octal, "hexadecimal": &options.hexadecimal, "number": &options.number,
  }
  onlySeparated := false
  readers := map[string]func(json.RawMessage) error{"onlyIfContainsSeparator": booleanOption(&onlySeparated)}
  own := map[string]*bool{}
  for name, groups := range kinds {
    readers[name] = func(value json.RawMessage) error {
      err := readRuleObject(value, map[string]func(json.RawMessage) error{
        "onlyIfContainsSeparator": func(value json.RawMessage) error {
          own[name] = new(bool)
          return booleanOption(own[name])(value)
        },
        "minimumDigits": integerOption(&groups.minimumDigits, 0),
        "groupLength":   integerOption(&groups.groupLength, 1),
      })
      if err != nil {
        return fmt.Errorf("an object of digit groups: %w", err)
      }
      return nil
    }
  }
  err := readRuleObject(raw, readers)
  for name, groups := range kinds {
    groups.onlySeparated = onlySeparated
    if own[name] != nil {
      groups.onlySeparated = *own[name]
    }
  }
  return options, err
})

func (unicornNumericSeparatorsStyle) Name() string { return "unicorn/numeric-separators-style" }
func (unicornNumericSeparatorsStyle) ValidateOptions(raw json.RawMessage) error {
  _, err := unicornNumericSeparatorsStyleOptionsCache.get(raw)
  return err
}
func (unicornNumericSeparatorsStyle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNumericLiteral, shimast.KindBigIntLiteral}
}
func (unicornNumericSeparatorsStyle) Check(ctx *Context, node *shimast.Node) {
  options, err := unicornNumericSeparatorsStyleOptionsCache.getForContext(ctx)
  if err != nil || touchesSyntaxError(ctx.File, node) {
    return
  }
  start, end := tokenRange(ctx.File, node)
  source := ctx.File.Text()[start:end]
  if styled := options.write(source); styled != source {
    ctx.ReportFix(node, "Invalid group length in numeric value.", TextEdit{Pos: start, End: end, Text: styled})
  }
}

// write returns the literal in the style of its kind.
func (options unicornNumericSeparatorsStyleOptions) write(source string) string {
  digits := strings.ReplaceAll(source, "_", "")
  groups, prefix := options.number, ""
  if len(digits) > 1 && digits[0] == '0' {
    switch digits[1] {
    case 'b', 'B':
      groups, prefix = options.binary, digits[:2]
    case 'o', 'O':
      groups, prefix = options.octal, digits[:2]
    case 'x', 'X':
      groups, prefix = options.hexadecimal, digits[:2]
    case '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
      return source
    }
  }
  if groups.onlySeparated && digits == source {
    return source
  }
  digits = digits[len(prefix):]
  if whole, isBigInt := strings.CutSuffix(digits, "n"); isBigInt {
    return prefix + groups.join(whole) + "n"
  }
  if prefix != "" {
    return prefix + groups.join(digits)
  }
  mantissa, mark, power := digits, "", ""
  if at := strings.IndexAny(digits, "eE"); at >= 0 {
    sign := at + 1
    if digits[sign] == '+' || digits[sign] == '-' {
      sign++
    }
    mantissa, mark, power = digits[:at], digits[at:sign], digits[sign:]
  }
  integer, fraction, hasPoint := strings.Cut(mantissa, ".")
  styled := groups.join(integer)
  if hasPoint {
    styled += "." + groups.joinFraction(fraction)
  }
  return styled + mark + groups.join(power)
}

// join separates digits into groups that end at the right.
func (groups unicornDigitGroups) join(digits string) string {
  return groups.split(digits, len(digits)%groups.groupLength)
}

// joinFraction separates digits into groups that start at the left.
func (groups unicornDigitGroups) joinFraction(digits string) string {
  return groups.split(digits, 0)
}

// split separates digits into groups behind a first one of the given length.
func (groups unicornDigitGroups) split(digits string, first int) string {
  if len(digits) < groups.minimumDigits {
    return digits
  }
  var parts []string
  if first > 0 {
    parts = append(parts, digits[:first])
  }
  for start := first; start < len(digits); start += groups.groupLength {
    parts = append(parts, digits[start:min(start+groups.groupLength, len(digits))])
  }
  return strings.Join(parts, "_")
}

func init() {
  Register(unicornNumericSeparatorsStyle{})
}
