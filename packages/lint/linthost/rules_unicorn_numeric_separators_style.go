// unicorn/numeric-separators-style: `_` makes a long number readable when its
// groups are the ones a reader expects, and misleads when they are not, as in
// `1_2345`.
//
// The rule writes each numeric and bigint literal with groups of one length and
// reports the literal that differs, also one without any `_`. A decimal number
// has groups of three from five digits on, a binary and an octal one groups of
// four, and a hexadecimal one groups of two, the bytes. The digits of an
// integer and of an exponent group from the right, those of a fraction from the
// left. A number that starts with a zero before another digit, as `0777`, may
// hold no separator. A literal that is no number, as `1e`, has no groups.
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/numeric-separators-style.md
package linthost

import (
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornNumericSeparatorsStyle struct{}

func (unicornNumericSeparatorsStyle) Name() string { return "unicorn/numeric-separators-style" }
func (unicornNumericSeparatorsStyle) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNumericLiteral, shimast.KindBigIntLiteral}
}
func (unicornNumericSeparatorsStyle) Check(ctx *Context, node *shimast.Node) {
  if source := nodeText(ctx.File, node); !touchesSyntaxError(ctx.File, node) && unicornNumberInStyle(source) != source {
    ctx.Report(node, "Invalid group length in numeric value.")
  }
}

// unicornNumberInStyle returns the literal in the style of its kind.
func unicornNumberInStyle(source string) string {
  digits := strings.ReplaceAll(source, "_", "")
  groups, prefix := unicornDigitGroups{minimumDigits: 5, groupLength: 3}, ""
  if len(digits) > 1 && digits[0] == '0' {
    switch digits[1] {
    case 'b', 'B', 'o', 'O':
      groups, prefix = unicornDigitGroups{groupLength: 4}, digits[:2]
    case 'x', 'X':
      groups, prefix = unicornDigitGroups{groupLength: 2}, digits[:2]
    case '0', '1', '2', '3', '4', '5', '6', '7', '8', '9':
      return source
    }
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

// unicornDigitGroups is the style of one kind of number.
type unicornDigitGroups struct {
  minimumDigits int
  groupLength   int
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
