package evidence

import (
  "encoding/json"
  "testing"
)

/**
 * Verifies the Prisma inventories of the claims serve the references exactly
 * when no reference adds a Prisma population.
 *
 * Loading the same schema twice costs a second parser process. Reusing the
 * claims' inventories for a reference that selects more would lose its units.
 *
 * 1. Decode a Prisma claim that cites Markdown and compare its populations.
 * 2. Decode a TypeScript claim that cites Prisma and compare its populations.
 * 3. Require equality in the first case and a difference in the second.
 *
 * @evidence contracts/testing.md#behavioral-verification samePrismaPopulations compares the claim side of a decoded configuration with the whole of it.
 * @evidence contracts/testing.md#independent-expectations Each configuration states by itself whether a reference reads a schema.
 * @evidence contracts/testing.md#distinguishing-cases A Markdown reference beside a Prisma one: an answer that is always equal, or never, fails one of them.
 * @evidence contracts/testing.md#execution-ownership TestAReferenceDecidesWhetherPrismaIsLoadedAgain is a Go unit entry that decodes two configurations in process and reads no file.
 */
func TestAReferenceDecidesWhetherPrismaIsLoadedAgain(t *testing.T) {
  sameRaw := json.RawMessage(`{
    "claims": [
      {
        "name": "schema",
        "type": "prisma",
        "files": ["prisma/**/*.prisma"],
        "symbol": "model",
        "reference": {
          "type": "markdown",
          "files": ["docs/**/*.md"],
          "symbol": "h2"
        }
      }
    ]
  }`)
  sameConfig, problems := decodeGraphConfig(sameRaw)
  if len(problems) != 0 {
    t.Fatalf("decode sameRaw: %v", problems)
  }
  resolveGraphBases(newMemoryProject("", nil).root, &sameConfig)
  if !samePrismaPopulations(claimPopulationConfig(sameConfig, artifactPrisma), sameConfig) {
    t.Fatal("expected Prisma claim config and active config with no Prisma references to match")
  }

  diffRaw := json.RawMessage(`{
    "claims": [
      {
        "name": "code",
        "type": "typescript",
        "files": ["src/**/*.ts"],
        "symbol": "function",
        "reference": {
          "type": "prisma",
          "files": ["prisma/**/*.prisma"],
          "symbol": "model"
        }
      }
    ]
  }`)
  diffConfig, problems := decodeGraphConfig(diffRaw)
  if len(problems) != 0 {
    t.Fatalf("decode diffRaw: %v", problems)
  }
  resolveGraphBases(newMemoryProject("", nil).root, &diffConfig)
  if samePrismaPopulations(claimPopulationConfig(diffConfig, artifactPrisma), diffConfig) {
    t.Fatal("expected Prisma claim config and active config with an extra Prisma reference to differ")
  }
}
