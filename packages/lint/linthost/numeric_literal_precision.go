package linthost

import (
  "math"
  "math/big"
  "strings"
)

const (
  largestFiniteDecimalMagnitude   = 308
  smallestRoundedDecimalMagnitude = -324
)

var (
  largestFiniteDecimalMagnitudeBig   = big.NewInt(largestFiniteDecimalMagnitude)
  smallestRoundedDecimalMagnitudeBig = big.NewInt(smallestRoundedDecimalMagnitude)
)

// normalizedDecimalLiteral is a decimal literal other than zero.
type normalizedDecimalLiteral struct {
  // coefficient holds the digits the literal asks for: the significant ones,
  // without the trailing zeroes of an integer, which only place the point.
  coefficient string
  // magnitude is the power of ten of the first significant digit.
  magnitude         *big.Int
  significantDigits string
}

// numericLiteralLosesPrecision reports whether JavaScript's IEEE-754 Number
// conversion preserves the significant digits requested by a numeric literal.
// It handles every Number spelling while leaving BigInt literals alone.
func numericLiteralLosesPrecision(text string) bool {
  // Only the suffix of a BigInt is an n.
  if strings.ContainsAny(text, "nN") {
    return false
  }
  clean := strings.TrimLeft(strings.ReplaceAll(text, "_", ""), "+-")

  // Exact IEEE-754 double fast path: every integer strictly below 2^53 is
  // represented without precision loss, so short plain decimal integers
  // (<= 15 digits, max 999_999_999_999_999 < 2^53) need no big.Int/big.Rat.
  if isShortExactDecimalInteger(clean) {
    return false
  }

  if base, digits, ok := nonDecimalInteger(clean); ok {
    if isShortExactRadixInteger(digits, base) {
      return false
    }
    return integerLiteralLosesPrecision(digits, base)
  }

  literal, ok := normalizeDecimalLiteral(clean)
  if !ok {
    return false
  }
  if literal.magnitude.Cmp(largestFiniteDecimalMagnitudeBig) > 0 ||
    literal.magnitude.Cmp(smallestRoundedDecimalMagnitudeBig) < 0 {
    return true
  }

  magnitude := int(literal.magnitude.Int64())
  intended := decimalLiteralValue(literal.significantDigits, magnitude)
  stored, _ := intended.Float64()
  if math.IsInf(stored, 0) || stored == 0 {
    return true
  }
  coefficient, storedMagnitude := roundFloatToDecimalPrecision(
    stored,
    len(literal.coefficient),
  )
  return storedMagnitude != magnitude || coefficient != literal.coefficient
}

// isShortExactDecimalInteger reports whether clean is a non-empty ASCII
// decimal integer of at most 15 digits (<= 999,999,999,999,999 < 2^53), which
// is always exact in IEEE-754 binary64.
func isShortExactDecimalInteger(clean string) bool {
  if len(clean) == 0 || len(clean) > 15 {
    return false
  }
  for i := 0; i < len(clean); i++ {
    if clean[i] < '0' || clean[i] > '9' {
      return false
    }
  }
  return true
}

// isShortExactRadixInteger reports whether digits in the given base (2, 8, 16)
// cannot exceed 53 significant bits after trimming leading zeroes.
func isShortExactRadixInteger(digits string, base int) bool {
  i := 0
  for i < len(digits) && digits[i] == '0' {
    i++
  }
  sig := len(digits) - i
  switch base {
  case 16:
    return sig <= 13 // 16^13 - 1 = 2^52 - 1 < 2^53
  case 8:
    return sig <= 17 // 8^17 - 1 = 2^51 - 1 < 2^53
  }
  return sig <= 53 // 2^53 - 1
}

func nonDecimalInteger(text string) (base int, digits string, ok bool) {
  lower := strings.ToLower(text)
  for _, prefix := range []struct {
    marker string
    base   int
  }{
    {marker: "0b", base: 2},
    {marker: "0o", base: 8},
    {marker: "0x", base: 16},
  } {
    if strings.HasPrefix(lower, prefix.marker) {
      return prefix.base, text[len(prefix.marker):], true
    }
  }
  if len(text) > 1 && text[0] == '0' {
    for index := 1; index < len(text); index++ {
      if text[index] < '0' || text[index] > '7' {
        return 10, text, false
      }
    }
    return 8, text[1:], true
  }
  return 10, text, false
}

func integerLiteralLosesPrecision(digits string, base int) bool {
  // The parser ends a literal at the first digit its base does not have.
  intended, _ := new(big.Int).SetString(digits, base)
  stored, _ := new(big.Float).SetInt(intended).Float64()
  actual := new(big.Rat).SetFloat64(stored)
  return actual == nil || actual.Cmp(new(big.Rat).SetInt(intended)) != 0
}

// normalizeDecimalLiteral reads a decimal literal. It returns false for zero and
// for a literal that ends behind its exponent sign, which the parser keeps.
func normalizeDecimalLiteral(text string) (normalizedDecimalLiteral, bool) {
  digits, exponentText, scientific := strings.Cut(strings.ToLower(text), "e")
  magnitude := new(big.Int)
  if scientific {
    if _, ok := magnitude.SetString(exponentText, 10); !ok {
      return normalizedDecimalLiteral{}, false
    }
  }
  integer, fraction, hasPoint := strings.Cut(digits, ".")
  integer = strings.TrimLeft(integer, "0")
  digits = integer + fraction
  significantDigits := strings.TrimLeft(digits, "0")
  if significantDigits == "" {
    return normalizedDecimalLiteral{}, false
  }
  coefficient := significantDigits
  if !hasPoint {
    coefficient = strings.TrimRight(coefficient, "0")
  }
  leadingZeroes := len(digits) - len(significantDigits)
  magnitude.Add(magnitude, big.NewInt(int64(len(integer)-1-leadingZeroes)))
  return normalizedDecimalLiteral{coefficient: coefficient, magnitude: magnitude, significantDigits: significantDigits}, true
}

func decimalLiteralValue(significantDigits string, magnitude int) *big.Rat {
  numerator, _ := new(big.Int).SetString(significantDigits, 10)
  scale := magnitude - len(significantDigits) + 1
  if scale >= 0 {
    numerator.Mul(numerator, decimalPower(scale))
    return new(big.Rat).SetInt(numerator)
  }
  return new(big.Rat).SetFrac(numerator, decimalPower(-scale))
}

func roundFloatToDecimalPrecision(value float64, precision int) (string, int) {
  exact := new(big.Rat).SetFloat64(value)
  magnitude := decimalMagnitude(exact, value)
  shift := precision - 1 - magnitude
  numerator := new(big.Int).Set(exact.Num())
  denominator := new(big.Int).Set(exact.Denom())
  if shift >= 0 {
    numerator.Mul(numerator, decimalPower(shift))
  } else {
    denominator.Mul(denominator, decimalPower(-shift))
  }

  quotient, remainder := new(big.Int), new(big.Int)
  quotient.QuoRem(numerator, denominator, remainder)
  if new(big.Int).Lsh(remainder, 1).Cmp(denominator) >= 0 {
    quotient.Add(quotient, big.NewInt(1))
  }

  coefficient := quotient.String()
  if len(coefficient) > precision {
    quotient.Quo(quotient, big.NewInt(10))
    coefficient = quotient.String()
    magnitude++
  }
  return coefficient, magnitude
}

func decimalMagnitude(exact *big.Rat, value float64) int {
  magnitude := int(math.Floor(math.Log10(value)))
  for exact.Cmp(decimalPowerRat(magnitude)) < 0 {
    magnitude--
  }
  for exact.Cmp(decimalPowerRat(magnitude+1)) >= 0 {
    magnitude++
  }
  return magnitude
}

func decimalPowerRat(exponent int) *big.Rat {
  if exponent >= 0 {
    return new(big.Rat).SetInt(decimalPower(exponent))
  }
  return new(big.Rat).SetFrac(big.NewInt(1), decimalPower(-exponent))
}

func decimalPower(exponent int) *big.Int {
  return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(exponent)), nil)
}
