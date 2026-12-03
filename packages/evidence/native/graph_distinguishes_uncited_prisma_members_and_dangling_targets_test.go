package evidence

import "testing"

/**
 * Verifies Prisma graph findings distinguish a present unacknowledged relation
 * from a citation to an absent model.
 *
 *  1. Cover the Sale model and Seller.id against the actual schema bridge.
 *  2. Require the remaining Seller.sales relation.
 *  3. Add a Discount citation and require its distinct unresolved finding.
 *
 * @evidence contracts/testing.md#behavioral-verification The graph rule produces the named relation obligation, then the named unresolved target. The real Prisma bridge supplies the model, column and relation inventory.
 * @evidence contracts/testing.md#independent-expectations The authored Sale hierarchy discharges its members. Seller.sales is a declared relation outside that hierarchy, and Discount is absent from the schema.
 * @evidence contracts/testing.md#distinguishing-cases A missing acknowledgement has a live declared target. The later invalid citation names an undeclared target without satisfying the live obligation.
 * @evidence contracts/testing.md#execution-ownership The Go unit executes the graph rule in process over prepared TypeScript and a real parser bridge. No consumer package installation or compiler host starts.
 */
func TestGraphDistinguishesUncitedPrismaMembersAndDanglingTargets(t *testing.T) {
  root := prismaBridgeRoot(t, nil)
  requireColdPrismaSchemaFixture(t, root, "prisma/schema.prisma", prismaBridgeSchema)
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
  member := runIndexRuleAtRoot(t, root, files, config)
  assertProblemContains(t, member, "Missing acknowledgement for 'prisma:Seller.sales'")

  files["src/discount.ts"] = `/** @evidence prisma:Discount The discount row. */
export interface IDiscount {}
`
  dangling := runIndexRuleAtRoot(t, root, files, config)
  assertProblemContains(t, dangling, "Unresolved evidence target 'prisma:Discount'")
}
