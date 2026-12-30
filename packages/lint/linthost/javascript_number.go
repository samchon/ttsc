package linthost

import (
  "errors"
  "math"
  "math/big"
  "strconv"
  "strings"
)

// javaScriptNumberOf mirrors Number(text) of JavaScript and reports false for
// NaN. The number parser of Go reads more than JavaScript does: `inf`, a
// separator and a sign in front of a radix.
func javaScriptNumberOf(text string) (float64, bool) {
  text = strings.TrimSpace(text)
  if text == "" {
    return 0, true
  }
  switch text {
  case "Infinity", "+Infinity":
    return math.Inf(1), true
  case "-Infinity":
    return math.Inf(-1), true
  }
  lower := strings.ToLower(text)
  switch lower {
  case "inf", "+inf", "-inf", "infinity", "+infinity", "-infinity":
    return 0, false
  }
  if strings.ContainsRune(text, '_') {
    return 0, false
  }
  if len(lower) > 1 && (lower[0] == '+' || lower[0] == '-') {
    unsigned := lower[1:]
    if strings.HasPrefix(unsigned, "0x") || strings.HasPrefix(unsigned, "0o") || strings.HasPrefix(unsigned, "0b") {
      return 0, false
    }
  }
  base := 0
  switch {
  case strings.HasPrefix(lower, "0x"):
    base = 16
  case strings.HasPrefix(lower, "0o"):
    base = 8
  case strings.HasPrefix(lower, "0b"):
    base = 2
  }
  if base != 0 {
    digits := text[2:]
    if digits == "" || digits[0] == '+' || digits[0] == '-' || strings.ContainsRune(digits, '_') {
      return 0, false
    }
    integer, ok := new(big.Int).SetString(digits, base)
    if !ok {
      return 0, false
    }
    number, _ := new(big.Float).SetInt(integer).Float64()
    return number, true
  }
  number, err := strconv.ParseFloat(text, 64)
  return number, err == nil || errors.Is(err, strconv.ErrRange)
}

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
