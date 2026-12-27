package utility

import (
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/test/programfiles"
)

// Verifies the utility host sends an empty array when the client must forget
// its old file list (#3512). Omitting the field preserves that list.
//
//  1. Encode a failure, a reuse marker and an empty Program.
//  2. Require the file list only on the last reply and check its JSON value.
//
// @evidence contracts/testing.md#behavioral-verification The utility response goes through the same JSON encoding as the host's output.
// @evidence contracts/testing.md#independent-expectations The launcher clears its list on an explicit empty array. Raw fields distinguish omission from null and an array.
// @evidence contracts/testing.md#distinguishing-cases A failure omits both fields. Reuse sends only the marker. TestCheckServeNamesItsFilesOnce covers populated lists.
// @evidence contracts/testing.md#execution-ownership Go discovers this package unit. It encodes prepared replies in memory without starting a host.
func TestUtilityEmptyProgramFiles(t *testing.T) {
  programfiles.CheckReplies(t,
    checkServeResponse{Status: 2},
    checkServeResponse{ProgramFilesUnchanged: true},
    checkServeResponse{ProgramFiles: []string{}},
  )
}
