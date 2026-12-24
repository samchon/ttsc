package main

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/wirefixture"
)

// TestAPIResultsMatchTheLaunchersMessages verifies the native compiler host
// writes exactly the members the launcher reads.
//
// The launcher ignores a member it does not know, so a renamed proof would only
// disable reuse, and a renamed diagnostic member would lose its position. The
// TypeScript unit `test_host_messages_survive_the_launcher` reads the same
// recorded messages.
//
//  1. Read the recorded compile and transform results as the production types.
//  2. Require every member set, none unknown, and the same message written back.
//
// @evidence contracts/testing.md#behavioral-verification The production types decode and encode each message.
// @evidence contracts/testing.md#independent-expectations The messages are recorded literals that the launcher's unit reads as well.
// @evidence contracts/testing.md#distinguishing-cases A renamed, an added and a lost member differ in one of the three passes. The one-shot transform has neither differences nor source maps.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one recorded file.
func TestAPIResultsMatchTheLaunchersMessages(t *testing.T) {
  file := filepath.Join("..", "..", "test", "fixtures", "unit", "host-messages.json")
  if err := wirefixture.Compare(file, "compile", &apiCompileResult{}); err != nil {
    t.Error(err)
  }
  if err := wirefixture.Compare(file, "transform", &apiTransformResult{}, "delta", "sourceMaps"); err != nil {
    t.Error(err)
  }
}
