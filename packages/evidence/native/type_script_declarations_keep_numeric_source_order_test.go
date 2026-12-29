package evidence

import (
  "testing"
)

/**
 * Verifies TypeScript declarations retain source order when byte offsets cross
 * a decimal digit boundary.
 *
 * JSDoc ranges are deduplicated through position keys. Sorting those keys as
 * strings places offset 107 before offset 22 and makes a later duplicate appear
 * to be the first acknowledgement in diagnostics.
 *
 *  1. Put one declaration at a two-digit offset and another at a three-digit one.
 *  2. Scan the TypeScript inventory.
 *  3. Assert declaration order follows numeric source positions.
 *
 * @evidence contracts/testing.md#behavioral-verification parseTypeScriptInventory must return the declarations First and Second in this order.
 * @evidence contracts/testing.md#independent-expectations The source order is authored. As strings the offset 107 of Second sorts before the offset 22 of First.
 * @evidence contracts/testing.md#distinguishing-cases The two offsets differ in their number of digits, which is where an order of strings leaves the numeric one.
 * @evidence contracts/testing.md#execution-ownership TestTypeScriptDeclarationsKeepNumericSourceOrder runs as a Go unit entry in the native package. parseTypeScriptInventory executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestTypeScriptDeclarationsKeepNumericSourceOrder(t *testing.T) {
  inventory := parseTypeScriptInventory(
    t,
    "src/ref.ts",
    `export const pad = 1;
/** @evidence First The first declaration. */
export interface FirstRef {}










/** @evidence Second The second declaration. */
export interface SecondRef {}
`,
  )
  if len(inventory.Declarations) != 2 {
    t.Fatalf("declaration count = %d", len(inventory.Declarations))
  }
  if inventory.Declarations[0].Target != "First" ||
    inventory.Declarations[1].Target != "Second" {
    t.Fatalf(
      "declaration order = %q, %q",
      inventory.Declarations[0].Target,
      inventory.Declarations[1].Target,
    )
  }
}
