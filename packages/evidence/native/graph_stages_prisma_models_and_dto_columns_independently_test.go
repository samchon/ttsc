package evidence

import (
  "encoding/json"
  "fmt"
  "strings"
  "testing"
)

/**
 * Verifies staged schema, DTO and controller claims owe distinct targets.
 *
 * 1. Prepare a decoded schema, a requirement and two TypeScript hosts.
 * 2. Enable the four backend claims in the prescribed order.
 * 3. Require each enabled claim's targets and silence from disabled claims.
 *
 * @evidence contracts/testing.md#behavioral-verification The native claim filter, materializer and evaluator run over parsed TypeScript and Markdown inventories and decoded Prisma units. Each enabled claim must report its own exact target population.
 * @evidence contracts/testing.md#independent-expectations The authored Sale model has one column and one relation. The DTO type owes the model and heading, its property owes only the column, and the controller owes the model and heading.
 * @evidence contracts/testing.md#distinguishing-cases Disabled and enabled prefixes separate the schema claim from both DTO claims and the controller. Repeated headings and model targets remain distinct obligations. The relation stays outside the column population.
 * @evidence contracts/testing.md#execution-ownership This Go unit owns five prefixes of the graph rules on prepared inputs. The installed Evidence case owns Prisma parsing, SDK generation and the package command outputs.
 */
func TestGraphStagesPrismaModelsAndDTOColumnsIndependently(t *testing.T) {
  const schemaPath = "prisma/schema.prisma"
  const requirement = "docs/requirement.md"
  const dtoPath = "src/Sale.ts"
  const controllerPath = "src/sales.ts"
  schema := &artifactInventory{Path: schemaPath, Type: artifactPrisma, Units: prismaModelUnits(prismaModel{
    Name: "Sale",
    Fields: []prismaField{
      {Name: "id", Symbol: "column"},
      {Name: "buyer", Symbol: "relation"},
    },
  })}
  for _, unit := range schema.Units {
    unit.Path = schemaPath
  }
  docs, diagnostics := scanProjectMarkdown(requirement, "## Requirement\n")
  assertNoProblems(t, diagnostics)
  markdown := map[string]*artifactInventory{requirement: docs}
  prisma := map[string]*artifactInventory{schemaPath: schema}
  typescript := map[string]*artifactInventory{
    dtoPath:        parseTypeScriptInventory(t, dtoPath, "export interface Sale { id: string; }"),
    controllerPath: parseTypeScriptInventory(t, controllerPath, "export function sales(): void {}"),
  }
  const template = `{"claims":[
    {"name":"schema-models","disabled":%t,"type":"prisma","files":["prisma/schema.prisma"],"symbol":"model",
     "reference":{"type":"markdown","files":["docs/requirement.md"],"symbol":"h2"}},
    {"name":"dto-types","disabled":%t,"type":"typescript","files":["src/Sale.ts"],"symbol":"type",
     "reference":[{"type":"markdown","files":["docs/requirement.md"],"symbol":"h2"},
                  {"type":"prisma","files":["prisma/schema.prisma"],"symbol":"model"}]},
    {"name":"dto-properties","disabled":%t,"type":"typescript","files":["src/Sale.ts"],"symbol":"property",
     "reference":{"type":"prisma","files":["prisma/schema.prisma"],"symbol":"column"}},
    {"name":"api-operations","disabled":%t,"type":"typescript","files":["src/sales.ts"],"symbol":"function",
     "reference":[{"type":"markdown","files":["docs/requirement.md"],"symbol":"h2"},
                  {"type":"prisma","files":["prisma/schema.prisma"],"symbol":"model"}]}
  ]}`
  expected := []struct {
    name    string
    targets []string
  }{
    {"schema-models", []string{"docs/requirement.md#requirement"}},
    {"dto-types", []string{"docs/requirement.md#requirement", "prisma:Sale"}},
    {"dto-properties", []string{"prisma:Sale.id"}},
    {"api-operations", []string{"docs/requirement.md#requirement", "prisma:Sale"}},
  }
  for prefix := 0; prefix <= len(expected); prefix++ {
    t.Run(fmt.Sprintf("enabled-%d", prefix), func(t *testing.T) {
      raw := fmt.Sprintf(template, prefix < 1, prefix < 2, prefix < 3, prefix < 4)
      config, errors := decodeGraphConfig(json.RawMessage(raw))
      assertNoProblems(t, errors)
      loader := newTypeScriptLoader("", typescript)
      states, problems := materializeClaimStates(anchoredGraph("", enabledGraphConfig(config)),
        graphInventories{Markdown: markdown, Prisma: prisma, TypeScript: typescript}, loader)
      messages := append(problems, evaluateEvidenceGraph(states, loader)...)
      total := 0
      for index, stage := range expected[:prefix] {
        identity := fmt.Sprintf("Claim %d ('%s')", index+1, stage.name)
        var findings []graphDiagnostic
        for _, message := range messages {
          if strings.Contains(message.Message, identity) {
            findings = append(findings, message)
          }
        }
        for _, target := range stage.targets {
          assertProblemContains(t, findings, "Missing acknowledgement for '"+target+"'")
        }
        total += len(stage.targets)
      }
      if len(messages) != total {
        t.Errorf("want %d total obligations, got %v", total, problemMessages(messages))
      }
    })
  }
}
