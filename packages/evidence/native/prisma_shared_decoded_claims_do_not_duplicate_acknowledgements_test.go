package evidence

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

/**
 * Verifies shared decoded Prisma citations and carrier exclusions count once.
 *
 * Two hard links name one schema file. Its model and its tag would otherwise
 * count once for each name, and a correct citation would be a duplicate.
 *
 *  1. Link a schema into a second folder and select both names with one claim.
 *  2. Turn its decoded model into units, and require one host, one tag and one obligation.
 *  3. Judge the graph for a citation and for an exclusion that only the second name may carry, and require silence.
 *
 * @evidence contracts/testing.md#behavioral-verification Preserves the two original hard-linked one-population fixtures: a positive Discounts citation with its review and an exclusion whose mirror spelling is its configured carrier. Actual walk/dedup, decoded outcome materialization, comment scan and graph evaluation must expose one host/declaration and close silently in both named cases.
 * @evidence contracts/testing.md#independent-expectations Each schema has one model and one tag on one physical line, so alias enumeration cannot create another semantic host or acknowledgement. The mirror name is independently authored as a selected carrier. Literal counts plus no diagnostics reject silent population loss as well as duplicate/placement findings. Authored decoded output does not establish parser admission.
 * @evidence contracts/testing.md#distinguishing-cases Positive citation deduplication contrasts with an exclusion whose other name is outside the carrier pattern. Each uses the exact original schema/document/config semantics. The complete state checks require the obligation and tag to survive before silence is accepted. No-carrier refusal, contradictory tags and two distinct files remain complementary policy cases.
 * @evidence contracts/testing.md#execution-ownership TestPrismaSharedDecodedClaimsDoNotDuplicateAcknowledgements registers two synchronous named native cases. It owns real t.TempDir files/hard links, decoded DTOs and in-process scan/materialization/evaluation. A refused os.Link fails the case. It starts no Node child, parser bridge, build or product host.
 */
func TestPrismaSharedDecodedClaimsDoNotDuplicateAcknowledgements(t *testing.T) {
  for _, scenario := range []struct {
    name   string
    schema string
    config string
  }{
    {name: "positive-citation", schema: "/// @evidence docs/pricing.md#discounts Sales are priced by the discount table.\n/// @evidenceReview docs/pricing.md#discounts Read the discount table.\nmodel sale {\n  id String @id\n}\n", config: `{"claims":[{
      "type":"prisma","files":["**/*.prisma"],"symbol":"model",
      "reference":{"type":"markdown","files":["docs/**/*.md"],"symbol":"h2"}
    }]}`},
    {name: "carrier-under-one-name", schema: "/// @evidenceExclude docs/pricing.md#discounts Discounts are priced outside this table.\nmodel sale {\n  id String @id\n}\n", config: `{"claims":[{
      "type":"prisma","files":["**/*.prisma"],"symbol":"model",
      "evidenceExcludeCarriers":["mirror/**"],
      "reference":{"type":"markdown","files":["docs/**/*.md"],"symbol":"h2"}
    }]}`},
  } {
    t.Run(scenario.name, func(t *testing.T) {
      root := t.TempDir()
      for _, directory := range []string{"store", "mirror"} {
        if err := os.MkdirAll(filepath.Join(root, directory), 0o755); err != nil {
          t.Fatal(err)
        }
      }
      if err := os.WriteFile(filepath.Join(root, "store", "main.prisma"), []byte(scenario.schema), 0o644); err != nil {
        t.Fatal(err)
      }
      if err := os.Link(filepath.Join(root, "store", "main.prisma"), filepath.Join(root, "mirror", "main.prisma")); err != nil {
        t.Fatal(err)
      }
      config := decodeInventoryConfig(t, root, scenario.config)
      capture := newPrismaCapture(evidenceSession{})
      addresses, _, problems := configuredPrismaAddresses(config, capture)
      if len(problems) != 0 || len(addresses) != 2 {
        t.Fatalf("one population must select both healthy names: %d, %v", len(addresses), problems)
      }
      inventories := map[string]*artifactInventory{}
      for _, address := range addresses {
        inventories[address.Key] = &artifactInventory{Path: address.Display, Type: artifactPrisma}
      }
      problems = prismaUnitsFromOutcome(root, distinctPrismaSources(root, addresses, capture.inputs), inventories,
        prismaSetOutcome{Models: []prismaModel{{Name: "sale", Fields: []prismaField{{Name: "id", Symbol: "column"}}}}}, config, capture)
      if len(problems) != 0 {
        t.Fatalf("decoded comment fan-out must be clean: %v", problems)
      }
      document, _ := scanProjectMarkdown("docs/pricing.md", "## Discounts {#discounts}\n")
      loader := newTypeScriptLoader(root, map[string]*artifactInventory{})
      states, problems := materializeClaimStates(config,
        graphInventories{Markdown: map[string]*artifactInventory{"docs/pricing.md": document}, Prisma: inventories}, loader)
      if len(states) != 1 || len(states[0].Hosts) != 1 || len(states[0].Declarations) != 1 ||
        len(states[0].References) != 1 || len(states[0].References[0].Units) != 1 {
        t.Fatalf("aliases must retain exactly one host, tag and obligation: %#v", states)
      }
      if reviews := strings.Count(scenario.schema, "@evidenceReview"); len(states[0].Reviews) != reviews {
        t.Fatalf("aliases must retain %d review, got %d", reviews, len(states[0].Reviews))
      }
      assertNoProblems(t, append(problems, evaluateEvidenceGraph(states, loader)...))
    })
  }
}
