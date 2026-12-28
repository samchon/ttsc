package evidence

import (
  "path/filepath"
  "strings"
  "testing"
)

/**
 * Verifies the default base still names no configuration property.
 *
 * `root: "."` folds into the base every un-rooted population shares, and a
 * stored spelling must not resurrect that as a second base spelled its own way.
 * The two configurations therefore have to produce the same diagnostics, not
 * merely similar ones.
 *
 *  1. Resolve the omitted root and the two spellings that fold onto the project
 *     root, one of which the decoder reduces before this is ever reached.
 *  2. Assert each is the default base and carries no declared spelling.
 *  3. Run a claim with `root: "."` and one with no root, and compare the output.
 *
 * @evidence contracts/testing.md#behavioral-verification resolvePopulationBase marks omitted, dot and dot-slash roots as default, with empty Declared and the project root as label. The rule diagnostics for omitted root and root dot must also agree exactly; this comparison supplements independent literal base-field expectations.
 * @evidence contracts/testing.md#independent-expectations The base-field expectations are authored literals from the contract that a root resolving onto the project root is the default base (Default true, empty Declared, label the slash-form project root). The uncited section of the authored document is the finding both runs owe.
 * @evidence contracts/testing.md#distinguishing-cases Three spellings ('', '.', './') fold to the default base, and a '.' root is compared against an omitted root through the graph. Both runs owe one section, so two empty lists cannot pass. No root resolving elsewhere is exercised here.
 * @evidence contracts/testing.md#execution-ownership TestTheDefaultBaseCarriesNoDeclaredSpelling is a selectable native Go unit entry. resolvePopulationBase and populationRootLabel are called directly, and runRootedGraph holds the files in memory, parses the TypeScript fixture and calls graphRule.Check in-process; no consumer, Node process or product host is started.
 */
func TestTheDefaultBaseCarriesNoDeclaredSpelling(t *testing.T) {
  root := newMemoryProject("project", nil).root
  for _, declared := range []string{"", ".", "./"} {
    base := resolvePopulationBase(root, declared)
    if !base.Default || base.Declared != "" {
      t.Errorf("root %q must resolve to the default base, got %+v", declared, base)
    }
    if label := populationRootLabel(base); label != filepath.ToSlash(root) {
      t.Errorf("default label of root %q = %q, want the project root", declared, label)
    }
  }
  files := map[string]string{
    "project/docs/spec.md": "## Sale {#sale}\n",
    "project/src/sale.ts":  "export interface ISale {}\n",
  }
  reference := `"reference":{"type":"markdown","files":["docs/**"],"symbol":"h2"}`
  declared := runRootedGraph(t, files, `{"claims":[{"type":"typescript","root":".",`+
    `"files":["src/**/*.ts"],"symbol":"type",`+reference+`}]}`)
  omitted := runRootedGraph(t, files, `{"claims":[{"type":"typescript",`+
    `"files":["src/**/*.ts"],"symbol":"type",`+reference+`}]}`)
  assertOwed(t, declared, "docs/spec.md#sale")
  if strings.Join(declared, "\n") != strings.Join(omitted, "\n") {
    t.Fatalf(
      "a root naming the project is the default base:\ndeclared:\n%s\nomitted:\n%s",
      strings.Join(declared, "\n"),
      strings.Join(omitted, "\n"),
    )
  }
}
