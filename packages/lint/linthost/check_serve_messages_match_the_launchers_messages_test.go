package linthost

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/wirefixture"
)

// TestCheckServeMessagesMatchTheLaunchersMessages verifies the resident lint
// host reads and writes exactly the members the launcher writes and reads.
//
// Each side ignores a member it does not know. One renamed on this side would
// silently check a stale Program, or lose the delegation of a sibling project.
// The TypeScript unit `test_host_messages_survive_the_launcher` holds the
// launcher to the same recorded messages.
//
//  1. Read the recorded request, every member of which this host knows.
//  2. Read the recorded reply without the members that only the compiler's own
//     and the linked host write. Require every other member set, none unknown,
//     and the same message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production types decode and encode each message.
// @evidence contracts/testing.md#independent-expectations The messages are recorded literals that the launcher's unit uses as well.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes, for both directions. Each member left out is named, and one the record no longer has fails.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestCheckServeMessagesMatchTheLaunchersMessages(t *testing.T) {
  file := filepath.Join("..", "..", "ttsc", "test", "fixtures", "unit", "host-messages.json")
  if err := wirefixture.Compare(file, "checkServeRequest", &serveCheckRequest{}); err != nil {
    t.Error(err)
  }
  if err := wirefixture.Compare(file, "checkServeReply", &serveCheckResponse{},
    "answersCandidates", "declined", "hostInputs", "hostInputHashes",
    "telemetry.incrementalDiagnostics", "telemetry.parsedFiles",
  ); err != nil {
    t.Error(err)
  }
}
