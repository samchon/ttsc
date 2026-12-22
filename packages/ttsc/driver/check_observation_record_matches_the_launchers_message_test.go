package driver

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/wirefixture"
)

// TestCheckObservationRecordMatchesTheLaunchersMessage verifies the document a
// check host writes has exactly the members the launcher reads.
//
// The launcher ignores a member it does not know, so one renamed here would
// only make every cached check stale. The TypeScript unit
// `test_host_messages_survive_the_launcher` reads the same recorded message.
//
//  1. Read the recorded message as the record, without the lint host's counts.
//  2. Require every member set, none unknown, and the same message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production record type decodes and encodes the message.
// @evidence contracts/testing.md#independent-expectations The message is a recorded literal that the launcher's unit reads as well.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestCheckObservationRecordMatchesTheLaunchersMessage(t *testing.T) {
  file := filepath.Join("..", "test", "fixtures", "unit", "host-messages.json")
  if err := wirefixture.Compare(file, "check", &checkObservationRecord{}, "checkedFiles", "lintedFiles"); err != nil {
    t.Fatal(err)
  }
}
