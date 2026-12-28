package linthost

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/wirefixture"
)

// TestCheckObservationRecordMatchesTheLaunchersMessage verifies the document
// that one lint check writes has exactly the members the launcher reads.
//
// The launcher ignores a member it does not know, so one renamed here would only
// make every cached check stale. The lint host writes its own graph and not that
// of the driver, whose unit holds the driver's record to the same message.
//
//  1. Read the recorded message as the record, without the members of a graph
//     that only the driver writes.
//  2. Require every member set, none unknown, and the same message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production record type decodes and encodes the message.
// @evidence contracts/testing.md#independent-expectations The message is a recorded literal that the launcher's unit reads as well.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes. The two counts belong to this host alone, and four members of the graph to the driver.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestCheckObservationRecordMatchesTheLaunchersMessage(t *testing.T) {
  file := filepath.Join("..", "..", "ttsc", "test", "fixtures", "unit", "host-messages.json")
  if err := wirefixture.Compare(file, "check", &lintCheckRecord{},
    "graph.compilationSnapshot", "graph.membership", "graph.contentMapperInputs", "graph.candidates",
  ); err != nil {
    t.Error(err)
  }
}
