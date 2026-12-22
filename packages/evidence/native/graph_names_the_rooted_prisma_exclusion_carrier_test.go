package evidence

import (
  "path/filepath"
  "strings"
  "testing"
)

/**
 * Verifies a refused Prisma exclusion names the carrier from its declared root.
 *
 *  1. Place a schema and a distinct exclusion carrier beside the project.
 *  2. Attach the deferred acknowledgement to the model outside that carrier.
 *  3. Require the exact rooted repair and retain the deferred obligation.
 *
 * @evidence contracts/testing.md#behavioral-verification The native graph rule over an ancestor schema reports the misplaced exclusion, the configured carrier path and the owed target.
 * @evidence contracts/testing.md#independent-expectations The configured carrier is schema/exclude.schema from the claim root. The model is in schema/main.prisma, so its exclusion provides no coverage.
 * @evidence contracts/testing.md#distinguishing-cases The model's ordinary citation covers the stored heading. The neighboring exclusion is refused and the deferred heading remains owed.
 * @evidence contracts/testing.md#execution-ownership The Go unit runs the graph rule and the Prisma loader over a temporary fixture whose parsed models are authored. No Node parser, installed consumer or compiler host starts.
 */
func TestGraphNamesTheRootedPrismaExclusionCarrier(t *testing.T) {
  schema := `/// A persisted sale.
///
/// @evidence docs/spec.md#stored Stores the required sale.
/// @evidenceExclude docs/spec.md#deferred The frontend owns this deferred section.
model sales {
  id String @id
}
`
  root := t.TempDir()
  project := filepath.Join(root, "project")
  const carrier = "/// Lint-only carrier for schema exclusions.\n"
  rememberDecodedPrismaSchema(t, project, map[string]string{
    "../schema/exclude.schema": carrier,
    "../schema/main.prisma":    schema,
  }, prismaModel{
    Name:          "sales",
    Documentation: "A persisted sale.\n\n@evidence docs/spec.md#stored Stores the required sale.\n@evidenceExclude docs/spec.md#deferred The frontend owns this deferred section.",
    Fields:        []prismaField{{Name: "id", Symbol: "column"}},
  })
  messages := runIndexRuleAtRoot(t, project, map[string]string{
    "src/placeholder.ts":       "export const placeholder = true;\n",
    "../schema/exclude.schema": carrier,
    "../docs/spec.md":          "## Stored {#stored}\n\n## Deferred {#deferred}\n",
  }, `{"claims":[{
    "name":"models","type":"prisma","root":"..",
    "files":["schema/**/*.prisma","schema/exclude.schema"],
    "evidenceExcludeCarriers":["schema/exclude.schema"],"symbol":"model",
    "reference":{"type":"markdown","root":"..","files":["docs/spec.md"],"symbol":"h2"}
  }]}`)
  assertProblemContains(t, messages, "Misplaced @evidenceExclude")
  assertProblemContains(t, messages, "'schema/exclude.schema'")
  assertProblemContains(t, messages, "Missing acknowledgement for 'docs/spec.md#deferred'")
  if len(messages) != 2 || countProblemsContaining(messages, "docs/spec.md#stored") != 0 {
    t.Fatalf("expected only the misplaced exclusion and the deferred obligation:\n%s", strings.Join(messages, "\n"))
  }
}
