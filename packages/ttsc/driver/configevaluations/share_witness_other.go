//go:build !windows

package configevaluations

import (
  "encoding/base64"
  "unicode/utf8"
)

func physicalPathWitness(physical string) string {
  if utf8.ValidString(physical) {
    return physical
  }
  return "/\x00ttsc-raw/" + base64.RawURLEncoding.EncodeToString([]byte(physical))
}
