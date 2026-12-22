package evidence

import (
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies Prisma graph findings distinguish a present unacknowledged relation
 * from a citation to an absent model.
 *
 *  1. Cover the Sale model and Seller.id against the decoded schema.
 *  2. Require exactly the uncited Seller model and Seller.sales relation.
 *  3. Add a Discount citation and require its distinct unresolved finding
 *     beside the same two obligations.
 *
 * @evidence contracts/testing.md#behavioral-verification The graph rule produces the named relation obligation, then the named unresolved target. The decoded schema supplies the model, column and relation inventory.
 * @evidence contracts/testing.md#independent-expectations The authored Sale hierarchy discharges its members, so no Sale obligation may appear. Seller.id is cited, while the Seller model and its Seller.sales relation are declared and uncited. Discount is absent from the schema.
 * @evidence contracts/testing.md#distinguishing-cases A missing acknowledgement has a live declared target. The later invalid citation names an undeclared target without satisfying the live obligation.
 * @evidence contracts/testing.md#execution-ownership The Go unit executes the graph rule in process over prepared TypeScript and authored parsed models. No Node parser, consumer installation or compiler host starts.
 */
func TestGraphDistinguishesUncitedPrismaMembersAndDanglingTargets(t *testing.T) {
  files := map[string]string{
    "prisma/schema.prisma": prismaBridgeSchema,
    "src/sale.ts": `/**
 * @evidence prisma:Sale The sale row and every member are exposed here.
 * @evidence prisma:Seller.id The seller identity is exposed here.
 */
export interface ISale {}
`,
  }
  const config = `{"claims":[{
    "type":"typescript","files":["src/**"],"symbol":"type",
    "reference":{"type":"prisma","files":["prisma/schema.prisma"],"symbol":["model","column","relation"]}
  }]}`
  owed := func(t *testing.T, problems []string, extra int) {
    t.Helper()
    assertProblemContains(t, problems, "Missing acknowledgement for 'prisma:Seller' ")
    assertProblemContains(t, problems, "Missing acknowledgement for 'prisma:Seller.sales'")
    if got := countProblemsContaining(problems, "Missing acknowledgement"); got != 2 || len(problems) != 2+extra {
      t.Fatalf("expected the Seller and Seller.sales obligations plus %d other findings:\n%s", extra, strings.Join(problems, "\n"))
    }
  }
  check := func() []string {
    project := newMemoryProject("", files)
    rememberDecodedPrismaSchema(t, project, []string{"prisma/schema.prisma"}, decodedPrismaBridgeModels()...)
    return project.check(config, rule.SeverityError).messages
  }
  owed(t, check(), 0)

  files["src/discount.ts"] = `/** @evidence prisma:Discount The discount row. */
export interface IDiscount {}
`
  dangling := check()
  assertProblemContains(t, dangling, "Unresolved evidence target 'prisma:Discount'")
  owed(t, dangling, 1)
}
