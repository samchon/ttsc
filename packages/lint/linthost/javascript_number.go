package linthost

import (
  "math"
  "strconv"
  "strings"
)

// javaScriptNumberString mirrors String(value) of JavaScript for every number
// but NaN, which neither JSON nor a literal can hold. JavaScript writes an
// exponent from 1e21 and below 1e-6 only, without a leading zero.
func javaScriptNumberString(value float64) string {
  size := math.Abs(value)
  switch {
  case size == 0:
    return "0"
  case math.IsInf(value, 1):
    return "Infinity"
  case math.IsInf(value, -1):
    return "-Infinity"
  case size >= 1e-6 && size < 1e21:
    return strconv.FormatFloat(value, 'f', -1, 64)
  }
  text := strconv.FormatFloat(value, 'e', -1, 64)
  exponent := strings.IndexByte(text, 'e') + len("e+")
  return text[:exponent] + strings.TrimLeft(text[exponent:], "0")
}
