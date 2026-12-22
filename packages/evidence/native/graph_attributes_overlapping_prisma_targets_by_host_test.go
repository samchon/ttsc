package evidence

import (
  "fmt"
  "testing"
)

/**
 * Verifies shared source files preserve independent Prisma claim host kinds.
 *
 *  1. Cite the Sale model from a type and its id column from a property.
 *  2. Select the same source with separate type/model and property/column claims.
 *  3. Withdraw the property citation and require the independently owed column.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual graph rule admits both valid citations over one parsed schema. Removing only the property citation leaves one id-column obligation.
 * @evidence contracts/testing.md#independent-expectations Authored model/column pairs distinguish owning hosts. The surviving type citation independently satisfies its model claim.
 * @evidence contracts/testing.md#distinguishing-cases The initial clean graph and changed single omission expose indiscriminate cross-claim attribution and silent loss of the property claim.
 * @evidence contracts/testing.md#execution-ownership The Go unit calls the native graph rule on a filesystem fixture whose parsed models are authored. It starts no Node parser and no native compiler host.
 */
func TestGraphAttributesOverlappingPrismaTargetsByHost(t *testing.T) {
  const model = `datasource db {
  provider = "postgresql"
}

model Sale {
  id String @id @db.Uuid
}
`
  const config = `{"claims":[
    {"name":"DTO models","type":"typescript","files":["src/Sale.ts"],"symbol":"type",
     "reference":{"type":"prisma","files":["prisma/schema.prisma"],"symbol":"model"}},
    {"name":"DTO columns","type":"typescript","files":["src/Sale.ts"],"symbol":"property",
     "reference":{"type":"prisma","files":["prisma/schema.prisma"],"symbol":"column"}}
  ]}`
  root := t.TempDir()
  rememberDecodedPrismaSchema(t, root, map[string]string{"prisma/schema.prisma": model},
    prismaModel{Name: "Sale", Fields: []prismaField{{Name: "id", Symbol: "column"}}})

  const sale = `/** @evidence prisma:Sale Materializes the Sale model. */
export interface Sale {
  %sid: string;
}
`
  run := func(property string) []string {
    return runIndexRuleAtRoot(t, root, map[string]string{
      "prisma/schema.prisma": model,
      "src/Sale.ts":          fmt.Sprintf(sale, property),
    }, config)
  }
  assertNoProblems(t, run("/** @evidence prisma:Sale.id Materializes the id column. */\n  "))
  incomplete := run("")
  assertProblemContains(t, incomplete, "Missing acknowledgement for 'prisma:Sale.id'")
  if count := countProblemsContaining(incomplete, "Missing acknowledgement"); count != 1 {
    t.Fatalf("only the removed column citation may be owed, got %d: %v", count, incomplete)
  }
}
