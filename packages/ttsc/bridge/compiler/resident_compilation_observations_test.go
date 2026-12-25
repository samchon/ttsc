package compiler

import (
  "context"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// ObservationsBeforeReload exposes the source strings collected before a
// change leaves the in-place path. It returns nil for an in-place update.
//
// @evidenceExclude contracts/testing.md#behavioral-verification The test observes the actual readings from follow through this accessor.
// @evidenceExclude contracts/testing.md#independent-expectations The caller supplies both the original and edited texts.
// @evidenceExclude contracts/testing.md#distinguishing-cases The caller controls the batch and reload trigger.
// @evidence contracts/testing.md#execution-ownership Only a test-owned resident host and disk participate.
func ObservationsBeforeReload(c *ResidentCompilation, paths []string) map[string]string {
  readings := make(map[tspath.PathKey]sourceReading)
  host := &parsingHost{CompilerHost: c.program.Host()}
  next, _, _ := c.follow(context.Background(), ResidentChange{Complete: true, Paths: paths}, host, readings)
  if next != nil {
    return nil
  }
  texts := make(map[string]string, len(readings))
  for _, reading := range readings {
    texts[reading.file.FileName().AsString()] = reading.text
  }
  return texts
}
