package linthost

import "testing"

// TestBoundariesDependenciesTakeAnAmbientModuleForAPackage verifies a package
// that the project only describes by `declare module` stays external.
//
// The declaration of its symbol lies in a file of the project. That file once
// became the target of the import, so a policy on the folder of the types hit
// every import of the package.
//
//  1. Describe a package in a declaration file that lies in an element.
//  2. Import the package, and a real file of the same element, from another one.
//  3. Require only the file under a policy on the element, and only the package
//     under a policy on external sources.
//
// @evidence contracts/testing.md#behavioral-verification The rule runs over a real Program and returns its findings.
// @evidence contracts/testing.md#independent-expectations TypeScript documents an ambient module as the description of code that lies elsewhere, and the folder of each file decides its element.
// @evidence contracts/testing.md#distinguishing-cases Both imports resolve to a declaration in the same folder, one by an ambient module and one by a file, and each policy reports exactly one.
// @evidence contracts/testing.md#execution-ownership runBoundaryRuleProgram loads the authored files into a Program in the lint Go process.
func TestBoundariesDependenciesTakeAnAmbientModuleForAPackage(t *testing.T) {
  source := `import { sale } from "legacy-shop";
import { price } from "../types/price";
void [sale, price];
`
  for _, scenario := range []struct{ policies, want string }{
    {`"policies":[{"from":"app","disallow":"types"}]`, `"../types/price"`},
    {`"checkAllOrigins":true,"policies":[{"from":"app","disallow":{"to":{"origin":"external","source":"legacy-shop"}}}]`, `"legacy-shop"`},
  } {
    t.Run(scenario.want, func(t *testing.T) {
      findings := runBoundaryRuleProgram(t, "boundaries/dependencies", "src/app/main.ts", source, `{
        "elements":[{"type":"app","pattern":"src/app/**"},{"type":"types","pattern":"src/types/**"}],
        "default":"allow",
        `+scenario.policies+`
      }`, map[string]string{
        "src/types/shop.d.ts": `declare module "legacy-shop" { export const sale: number; }`,
        "src/types/price.ts":  "export const price = 1;",
      }, map[string]any{"module": "ESNext", "moduleResolution": "Bundler"})
      assertBoundaryFindingTexts(t, source, findings, scenario.want)
    })
  }
}
