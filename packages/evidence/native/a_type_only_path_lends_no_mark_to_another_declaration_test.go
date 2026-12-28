package evidence

import "testing"

/**
 * Verifies a type-only path lends no mark to another declaration.
 *
 * Two entries under one public name are not always one declaration: an explicit
 * named re-export shadows a star, and the two then name different files. Union
 * the mark across them and the entry describes a path nothing produced, with
 * `Path` from one and the mark from the other, so the value members of a
 * declaration this module reaches only type-only are published. That is the
 * leak the type-only edge exists to stop, arriving through the repair for a
 * different one, and the whole suite stayed green under it.
 *
 * A named re-export hides the star, so the class the barrel names by value is
 * the only one published, whichever line comes first.
 *
 *  1. Reach two different classes of one name, one type-only and one by value.
 *  2. Forward both from a middle barrel, in each order, and re-export by name.
 *  3. Require the class exported by value with its member, and nothing else.
 *
 * @evidence contracts/testing.md#behavioral-verification assertReexportedFrom runs the graph rule over two classes named Sale (a.ts with `alpha`, b.ts with `beta`) forwarded from a middle barrel by `export type * from a` and `export { Sale } from b` in both orders, re-exported by name from the entry; the published population must be exactly `Sale` and `Sale.prototype.beta`.
 * @evidence contracts/testing.md#independent-expectations TypeScript lets an explicit export hide a star export of the same name, so the authored list names the class of b.ts and its value member. A type-only edge publishes no value member, so `alpha` can never appear.
 * @evidence contracts/testing.md#distinguishing-cases Two orders of the same pair of paths guard against a mark united across different declarations and against a choice by source order. The list is exact, so a traversal that publishes nothing fails.
 * @evidence contracts/testing.md#execution-ownership TestATypeOnlyPathLendsNoMarkToAnotherDeclaration is a Go unit entry in the native test process; it runs the graph rule over fixtures in memory, with no consumer install or product host.
 */
func TestATypeOnlyPathLendsNoMarkToAnotherDeclaration(t *testing.T) {
  layout := func(middle string) map[string]string {
    return map[string]string{
      "src/a.ts": `
export class Sale {
  alpha: number = 0;
}
`,
      "src/b.ts": `
export class Sale {
  beta: number = 0;
}
`,
      "src/middle.ts": middle,
      "src/index.ts":  "export { Sale } from \"./middle.js\";\n",
    }
  }
  for label, middle := range map[string]string{
    "the star first": "export type * from \"./a.js\";\nexport { Sale } from \"./b.js\";\n",
    "the name first": "export { Sale } from \"./b.js\";\nexport type * from \"./a.js\";\n",
  } {
    assertReexportedFrom(t, label, layout(middle), "src/index.ts", []string{"Sale", "Sale.prototype.beta"})
  }
}
