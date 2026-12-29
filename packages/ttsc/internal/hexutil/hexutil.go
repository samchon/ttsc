// Package hexutil provides allocation-free validation of lowercase hexadecimal
// digests and lowercase ASCII alphanumeric-dash identifiers.
package hexutil

// IsLowerHex reports whether value has exact byte length length and consists
// solely of lowercase ASCII hexadecimal digits ('0'-'9', 'a'-'f').
//
// @evidence contracts/common.md#principled-implementation Checks exact length and ASCII byte ranges directly without decoding into temporary buffers.
// @evidence contracts/common.md#clear-and-simple-design One shared helper replaces duplicated lowercase hex validators across driver, cache, artifacts, and lspserver.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects uppercase hex and non-ASCII runes strictly by exact byte range rather than loose decoding or case folding.
// @evidence contracts/common.md#meaningful-documentation Native prose states exact byte-length and lowercase ASCII hex requirements.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure byte-range inspection over caller-provided strings with no OS or path calls.
// @evidence contracts/performance.md#efficient-algorithms Runs a single bounded byte loop of at most length bytes with zero heap allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Stateless predicate holds no shared cache.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates and retains no memory or handles.
func IsLowerHex(value string, length int) bool {
  if len(value) != length {
    return false
  }
  for index := 0; index < len(value); index++ {
    b := value[index]
    if (b < '0' || b > '9') && (b < 'a' || b > 'f') {
      return false
    }
  }
  return true
}

// IsLowerSHA256 reports whether value is a 64-character lowercase hexadecimal
// SHA-256 digest.
//
// @evidence contracts/common.md#principled-implementation Enforces exact 64-byte lowercase hexadecimal syntax for SHA-256 digests.
// @evidence contracts/common.md#clear-and-simple-design Delegates directly to IsLowerHex with length 64.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects uppercase or truncated digests without allocating decoded byte slices.
// @evidence contracts/common.md#meaningful-documentation Native prose states the exact SHA-256 hex digest contract.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure byte-range check with no OS dependencies.
// @evidence contracts/performance.md#efficient-algorithms Scans at most 64 bytes with zero heap allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Stateless predicate holds no shared cache.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates and retains no memory or handles.
func IsLowerSHA256(value string) bool {
  return IsLowerHex(value, 64)
}

// IsLowerAlphaNumDash reports whether value is non-empty, has byte length at
// most maxLen, and contains only lowercase ASCII letters ('a'-'z'), digits
// ('0'-'9'), or '-'.
//
// @evidence contracts/common.md#principled-implementation Enforces non-empty length bounds and exact lowercase ASCII alphanumeric-dash characters by byte range.
// @evidence contracts/common.md#clear-and-simple-design Single shared validator replaces repeated strings.ContainsRune loops across artifact and cache packages.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects empty strings, oversized names, uppercase letters, and non-ASCII characters explicitly.
// @evidence contracts/common.md#meaningful-documentation Native prose states length bounds and allowed character set.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure ASCII byte-range inspection with no OS dependencies.
// @evidence contracts/performance.md#efficient-algorithms Single linear byte scan bounded by maxLen with zero allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Stateless predicate holds no shared cache.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Allocates and retains no memory or handles.
func IsLowerAlphaNumDash(value string, maxLen int) bool {
  if len(value) == 0 || len(value) > maxLen {
    return false
  }
  for index := 0; index < len(value); index++ {
    b := value[index]
    if (b < 'a' || b > 'z') && (b < '0' || b > '9') && b != '-' {
      return false
    }
  }
  return true
}
