package evidence

import (
  "slices"
  "testing"
)

/**
 * Verifies an address, a source and a target that are spelled more than once
 * count once.
 *
 * Configurations and barrels repeat themselves. A repeated alias would be
 * offered twice, and a repeated source would be parsed twice.
 *
 * 1. Publish one type under one alias from two modules.
 * 2. Name one Swagger source in two claims.
 * 3. Cite one section through three spellings of its file.
 *
 * @evidence contracts/testing.md#behavioral-verification The export traversal lists the aliases of a unit, the configuration lists its Swagger sources, and the graph rule settles each citation of a section that it owes without one.
 * @evidence contracts/testing.md#independent-expectations One declaration, one document and one section exist, whatever the number of places that name them.
 * @evidence contracts/testing.md#distinguishing-cases The first module publishes the name of the declaration, and the other two the same alias. The section is cited by its path, behind `./`, and with the separator of Windows.
 * @evidence contracts/testing.md#execution-ownership TestARepeatedAddressIsOneAddress is a Go unit entry over files in memory.
 */
func TestARepeatedAddressIsOneAddress(t *testing.T) {
  project := newMemoryProject("", map[string]string{
    "src/left.ts":  "export { Shape as Alias } from './shape';\n",
    "src/right.ts": "export { Shape as Alias } from './shape';\n",
    "src/shape.ts": "export interface Shape {}\n",
  })
  population := materializeEntryUnits(
    newTypeScriptLoader(project.root, nil, project.inputReader()),
    []string{"src/shape.ts", "src/left.ts", "src/right.ts"},
    symbolSet{"type": true},
  )
  if len(population.Units) != 1 || population.Units[0].Target != "Shape" || !slices.Equal(population.Units[0].Aliases, []string{"Alias"}) {
    t.Errorf("one type has the units %#v", population.Units)
  }

  const claim = `{"type":"typescript","files":["src/*.ts"],"reference":{"type":"swagger","file":"api/swagger.json"}}`
  config := decodeInventoryConfig(t, project.root, `{"claims":[`+claim+`,`+claim+`]}`)
  if sources := configuredSwaggerSources(config); !slices.Equal(sources, []string{"api/swagger.json"}) {
    t.Errorf("sources: %q", sources)
  }

  for _, target := range []string{"docs/spec.md#contract", "./docs/spec.md#contract", `docs\spec.md#contract`} {
    t.Run(target, func(t *testing.T) {
      assertSatisfied(t, runIndexRule, map[string]string{
        "docs/spec.md": "## Contract {#contract}\n",
        "src/view.ts":  "/** @evidence " + target + " Shows the contract. */\nexport function view(): void {}\n",
      }, `{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"markdown","files":["docs/*.md"],"symbol":"h2"}}]}`, owedUnit{"Markdown H2", "docs/spec.md#contract"})
    })
  }
}
