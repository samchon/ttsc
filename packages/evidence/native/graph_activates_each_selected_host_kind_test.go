package evidence

import (
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies TypeScript, Markdown and Prisma hosts activate separate obligations.
 *
 *  1. Configure an uncited callable, heading and schema model.
 *  2. Evaluate the original three claim/reference directions together.
 *  3. Require two Markdown obligations and one Prisma obligation.
 *
 * @evidence contracts/testing.md#behavioral-verification The native graph rule produces exact duplicate Markdown and single Prisma target counts over a schema whose decoded model is already known.
 * @evidence contracts/testing.md#independent-expectations The callable and model each owe the only reference heading. The claim heading independently owes the only schema model.
 * @evidence contracts/testing.md#distinguishing-cases Two claims targeting the same Markdown address retain both findings. A third, inverse claim retains one Prisma address.
 * @evidence contracts/testing.md#execution-ownership The Go unit drives the actual graph rule in process. The model is supplied, so no Prisma loader, installation or compiler host starts.
 */
func TestGraphActivatesEachSelectedHostKind(t *testing.T) {
  const model = "model contract {\n  id String @id\n}\n"
  project := newMemoryProject("", map[string]string{
    "src/claim.ts":       "export const run = (): void => {};\n",
    "docs/claim.md":      "## Claim\n",
    "docs/reference.md":  "## Requirement\n",
    "prisma/main.prisma": model,
  })
  rememberDecodedPrismaSchema(t, project, []string{"prisma/main.prisma"},
    prismaModel{Name: "contract", Fields: []prismaField{{Name: "id", Symbol: "column"}}})

  findings := project.check(`{"claims":[
    {"type":"typescript","files":["src/**"],"symbol":"function",
     "reference":{"type":"markdown","files":["docs/reference.md"],"symbol":"h2"}},
    {"type":"markdown","files":["docs/claim.md"],"symbol":"h2",
     "reference":{"type":"prisma","files":["prisma/main.prisma"],"symbol":"model"}},
    {"type":"prisma","files":["prisma/main.prisma"],"symbol":"model",
     "reference":{"type":"markdown","files":["docs/reference.md"],"symbol":"h2"}}
  ]}`, rule.SeverityError).messages
  if count := countProblemsContaining(findings, "Missing acknowledgement for 'docs/reference.md#requirement'"); count != 2 {
    t.Errorf("the callable and model must each owe the heading, got %d: %v", count, findings)
  }
  if count := countProblemsContaining(findings, "Missing acknowledgement for 'prisma:contract'"); count != 1 {
    t.Errorf("the claim heading must owe the model once, got %d: %v", count, findings)
  }
}
