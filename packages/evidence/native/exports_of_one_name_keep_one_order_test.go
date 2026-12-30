package evidence

import (
  "slices"
  "testing"
)

/**
 * Verifies the bindings that a module publishes under one name stand in one
 * order.
 *
 * TypeScript refuses such a module, and the lint still answers a citation of it.
 * The answer reads the first binding, so an order that Go's maps decide gives
 * another message in each run.
 *
 * 1. Publish eight local bindings under one name, against the alphabet.
 * 2. Make four of them the default of the module too.
 * 3. Require both names to list their bindings by the alphabet, once each.
 *
 * @evidence contracts/testing.md#behavioral-verification collectModuleExports reads a parsed source, and the local names of its table are compared in their order.
 * @evidence contracts/testing.md#independent-expectations Both lists are written by hand from the names in the source.
 * @evidence contracts/testing.md#distinguishing-cases A random order gives the eight names in the right order once in 40320 runs. The defaults pass through a second map, and the source has the opposite order, so an order taken from it fails too.
 * @evidence contracts/testing.md#execution-ownership TestExportsOfOneNameKeepOneOrder is a Go unit entry that parses a string in process and reads no file.
 */
func TestExportsOfOneNameKeepOneOrder(t *testing.T) {
  exports := collectModuleExports(parseTestSourceFile(t, "src/exports.ts", `
const h = 1, g = 1, f = 1, e = 1, d = 1, c = 1, b = 1, a = 1;
export { h as one, g as one, f as one, e as one, d as one, c as one, b as one, a as one };
export { h as default, f as default, d as default, b as default };
`))
  locals := map[string][]string{}
  for _, export := range exports {
    if names := locals[export.Public]; !slices.Contains(names, export.Local) {
      locals[export.Public] = append(names, export.Local)
    }
  }
  for public, want := range map[string][]string{
    "one":     {"a", "b", "c", "d", "e", "f", "g", "h"},
    "default": {"b", "d", "f", "h"},
  } {
    if got := locals[public]; !slices.Equal(got, want) {
      t.Errorf("%s publishes %q, want %q", public, got, want)
    }
  }
}
