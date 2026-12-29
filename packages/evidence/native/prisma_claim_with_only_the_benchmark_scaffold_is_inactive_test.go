package evidence

import (
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies a Prisma claim stays inactive over a model-free scaffold and
 * activates with its first model.
 *
 * `prisma/schema/main.prisma` is a matched schema file whose generator and
 * datasource blocks declare no model. An inactive claim must not read its
 * reference, so the missing reference roots stay unreported until a host of
 * their own claim appears.
 *
 *  1. Load the scaffold and one model, and filter a model claim by each.
 *  2. Run the whole rule over the scaffold with data-only TypeScript and
 *     H1-only Markdown.
 *  3. Add a function, a heading and a model one at a time, and require each to
 *     fail on its own missing reference and on no other.
 *
 * @evidence contracts/testing.md#behavioral-verification loadPrismaInventories must be clean for both schemas, and activeGraphConfig must drop the scaffold's claim and keep the model's. graphRule.Check over the scaffold yields failed=false and no messages. A function, an H2 or a model yields failed=true and names its own missing reference root and neither of the other two.
 * @evidence contracts/testing.md#independent-expectations A claim that selects no visible unit is inactive, and one selected unit activates it. The scaffold's two generators and datasource declare no model. Claim counts and root names are literals.
 * @evidence contracts/testing.md#distinguishing-cases Each of the three artifact kinds activates alone beside the all-inactive graph, which exposes blanket suppression. TestPrismaDecodedPopulationControlsActivation owns hidden and failed populations.
 * @evidence contracts/testing.md#execution-ownership TestPrismaClaimWithOnlyTheBenchmarkScaffoldIsInactive runs the loader and the rule in the Go test process over authored parsed models. test-evidence's loader case parses the same scaffold and model with the real parser.
 */
func TestPrismaClaimWithOnlyTheBenchmarkScaffoldIsInactive(t *testing.T) {
  const schemaPath = "prisma/schema/main.prisma"
  const model = "model target {\n  id String @id\n}\n"
  // remember stores what the schema of a project parses to.
  remember := func(t *testing.T, project memoryProject, schema string) {
    t.Helper()
    models := []prismaModel{}
    if schema == model {
      models = append(models, prismaModel{Name: "target", Fields: []prismaField{{Name: "id", Symbol: "column"}}})
    }
    rememberDecodedPrismaSchema(t, project, []string{schemaPath}, models...)
  }
  for _, scenario := range []struct {
    name   string
    schema string
    claims int
  }{
    {"scaffold-selects-nothing", emptyPrismaScaffold, 0},
    {"model-is-selected", model, 1},
  } {
    t.Run(scenario.name, func(t *testing.T) {
      project := newMemoryProject("", map[string]string{schemaPath: scenario.schema})
      remember(t, project, scenario.schema)
      config := project.config(t, `{"claims":[{
        "type":"prisma",
        "files":["prisma/schema/**/*.prisma"],
        "symbol":"model",
        "reference":{"type":"markdown","root":"missing-docs","files":["**/*.md"],"symbol":"h2"}
      }]}`)
      inventories, problems := loadPrismaInventories(project.root, config, newPrismaCapture(project.session()))
      if len(problems) != 0 {
        t.Fatalf("the schema must load cleanly: %v", problems)
      }
      active := activeGraphConfig(config, graphInventories{Prisma: inventories})
      if len(active.Claims) != scenario.claims {
        t.Errorf("expected %d active claim(s), got %d", scenario.claims, len(active.Claims))
      }
    })
  }
  const wholeConfig = `{"claims":[
    {"type":"typescript","files":["src/**/*.ts"],"symbol":"function","reference":{"type":"markdown","root":"missing-typescript-docs","files":["**/*.md"],"symbol":"h2"}},
    {"type":"markdown","files":["docs/claim.md"],"symbol":"h2","reference":{"type":"prisma","root":"missing-markdown-prisma","files":["**/*.prisma"],"symbol":"model"}},
    {"type":"prisma","files":["prisma/schema/main.prisma"],"symbol":"model","reference":{"type":"markdown","root":"missing-prisma-docs","files":["**/*.md"],"symbol":"h2"}}
  ]}`
  for _, scenario := range []struct {
    name        string
    schema      string
    source      string
    document    string
    missingRoot string
  }{
    {"three-inactive-hosts", emptyPrismaScaffold, "export const value = 1;\n", "# Claim\n", ""},
    {"function-activates-reference", emptyPrismaScaffold, "export const value = 1;\nexport function selected(): void {}\n", "# Claim\n", "missing-typescript-docs"},
    {"heading-activates-reference", emptyPrismaScaffold, "export const value = 1;\n", "# Claim\n## Selected\n", "missing-markdown-prisma"},
    {"model-activates-reference", model, "export const value = 1;\n", "# Claim\n", "missing-prisma-docs"},
  } {
    t.Run(scenario.name, func(t *testing.T) {
      project := newMemoryProject("", map[string]string{
        "src/claim.ts":  scenario.source,
        "docs/claim.md": scenario.document,
        schemaPath:      scenario.schema,
      })
      remember(t, project, scenario.schema)
      result := project.check(wholeConfig, rule.SeverityError)
      if result.failed != (scenario.missingRoot != "") {
        t.Errorf("unexpected failure state %v: %v", result.failed, result.messages)
      }
      if scenario.missingRoot == "" {
        assertNoProblems(t, result.messages)
      }
      for _, root := range []string{"missing-typescript-docs", "missing-markdown-prisma", "missing-prisma-docs"} {
        reported := countProblemsContaining(result.messages, root) != 0
        if reported != (root == scenario.missingRoot) {
          t.Errorf("the reference below %q: reported=%v in %v", root, reported, result.messages)
        }
      }
    })
  }
}
