package utility

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/wirefixture"
)

// TestCheckServeMessagesMatchTheLaunchersMessages verifies the linked check
// host reads and writes exactly the members the launcher writes and reads.
//
// Each side ignores a member it does not know. One renamed on this side would
// silently check a stale Program, or lose a file the watch has to follow. The
// TypeScript unit `test_host_messages_survive_the_launcher` holds the launcher
// to the same recorded messages.
//
//  1. Read the recorded request without the two members that only a host with
//     several projects reads.
//  2. Read the recorded reply without the members that only the compiler's own
//     host writes. Require every other member set, none unknown, and the same
//     message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production types decode and encode each message.
// @evidence contracts/testing.md#independent-expectations The messages are recorded literals that the launcher's unit uses as well.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes, for both directions. Each member left out is named, and one the record no longer has fails.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestCheckServeMessagesMatchTheLaunchersMessages(t *testing.T) {
  file := filepath.Join("..", "test", "fixtures", "unit", "host-messages.json")
  if err := wirefixture.Compare(file, "checkServeRequest", &checkServeRequest{}, "project", "release"); err != nil {
    t.Error(err)
  }
  if err := wirefixture.Compare(file, "checkServeReply", &checkServeResponse{}, "declined", "telemetry.parsedFiles"); err != nil {
    t.Error(err)
  }
}
