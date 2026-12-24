package utility

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/wirefixture"
)

// TestTransformMessagesMatchTheLaunchersMessages verifies the transform host
// reads and writes exactly the members the launcher writes and reads.
//
// Each side ignores a member it does not know. One renamed on this side would
// silently lose a dependency, a proof or a reuse grant. The TypeScript unit
// `test_host_messages_survive_the_launcher` holds the launcher to the same
// recorded messages.
//
//  1. Read the recorded envelope, request and reply as the production types.
//  2. Require every member set, none unknown, and the same message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production types decode and encode each message.
// @evidence contracts/testing.md#independent-expectations The messages are recorded literals that the launcher's unit uses as well.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes, for both directions of the protocol.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestTransformMessagesMatchTheLaunchersMessages(t *testing.T) {
  file := filepath.Join("..", "test", "fixtures", "unit", "host-messages.json")
  for name, message := range map[string]any{
    "transform":    &transformResult{},
    "serveRequest": &transformServeRequest{},
    "serveReply":   &transformServeResponse{},
  } {
    if err := wirefixture.Compare(file, name, message); err != nil {
      t.Error(err)
    }
  }
}
