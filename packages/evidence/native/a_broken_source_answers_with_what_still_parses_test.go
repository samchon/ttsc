package evidence

import (
  "path"
  "testing"
)

/**
 * Verifies every rule of the package answers over a source that does not parse.
 *
 * An editor asks while the author types. The parser then leaves names without
 * text, empty lists and nodes without width, and a rule that reads one of them
 * as a complete declaration ends the whole run.
 *
 * 1. Put one broken declaration behind two whole interfaces.
 * 2. Run the graph rule with a link to a name that the source lacks.
 * 3. Run the todo, singular, documented and review rules.
 * 4. Require the findings on the whole interfaces and on each name still bound.
 *
 * @evidence contracts/testing.md#behavioral-verification The graph rule must report the absent name and owe `Whole`, `Whole.size` and the bound name of the row; todo, singular and documented must report the whole interfaces, and review must stay silent.
 * @evidence contracts/testing.md#independent-expectations The interfaces stand before the broken text, so their findings follow from the source as a reader sees it and not from the parser's recovery.
 * @evidence contracts/testing.md#distinguishing-cases A missing name occurs in a pattern, a nested pattern, a rest element, a parameter, a member, a declaration, an import and an export, beside a missing body, value and closing token. A pattern that keeps a second name shows that only the missing one is skipped.
 * @evidence contracts/testing.md#execution-ownership TestABrokenSourceAnswersWithWhatStillParses is a Go unit entry that parses each source in process and keeps its project in memory.
 */
func TestABrokenSourceAnswersWithWhatStillParses(t *testing.T) {
  const whole = "/** @todo Give it a unit. */\nexport interface Whole {\n  size: number;\n}\nexport interface Second {}\n"
  for _, row := range []struct {
    name   string
    file   string
    broken string
    bound  string
  }{
    {name: "object pattern", broken: "export const { a: , kept } = source;", bound: "kept"},
    {name: "array pattern", broken: "export const [kept, ...] = source;", bound: "kept"},
    {name: "nested pattern", broken: "export const { outer: { inner: , kept } } = source;", bound: "kept"},
    {name: "variable", broken: "export const = 1;"},
    {name: "variable list", broken: "export const"},
    {name: "function", broken: "export function (value): void {}"},
    {name: "class", broken: "export class"},
    {name: "class member", broken: "export class Broken { @decorated }"},
    {name: "constructor parameter", broken: "export class Broken { constructor(public , readonly [a: ]) {} }"},
    {name: "constructor without parameters", broken: "export class Broken { constructor }"},
    {name: "interface", broken: "export interface Broken"},
    {name: "interface member", broken: "export interface Broken { length: "},
    {name: "enum", broken: "export enum { , }"},
    {name: "alias", broken: "export type Broken = ;"},
    {name: "alias in parentheses", broken: "export type Broken = ("},
    {name: "namespace", broken: "export namespace Broken. {}"},
    {name: "module without a body", broken: "declare module \"broken\";"},
    {name: "default import", broken: "import other from ;"},
    {name: "named import", broken: "import { a as , } from \"./other\";"},
    {name: "namespace import", broken: "import * as \"./other\";"},
    {name: "import assignment", broken: "import other = ;"},
    {name: "required import", broken: "import other = require();"},
    {name: "export list", broken: "export { a as , };"},
    {name: "forwarded list", broken: "export { a as } from ;"},
    {name: "default export", broken: "export default"},
    {name: "decorator", broken: "@decorated"},
    {name: "comment", broken: "/** @evidence"},
    {name: "template", broken: "export const text = `/* ${"},
    {name: "element", file: "broken.tsx", broken: "export const view = <a>{ /** text */ }</b>;"},
  } {
    t.Run(row.name, func(t *testing.T) {
      name := path.Join("src", "broken.ts")
      if row.file != "" {
        name = path.Join("src", row.file)
      }
      source := whole + row.broken
      messages := runIndexRule(t, map[string]string{
        name:             source,
        "docs/review.md": "## Review\n<!-- @link ../" + name + "#Absent Reviews this target. -->\n",
      }, `{"claims":[
        {"type":"markdown","files":["docs/review.md"],"symbol":"h2","reference":{"type":"typescript","files":["src/**"],"symbol":["type","property"]}}
      ]}`)
      assertProblemContains(t, messages, "Missing TypeScript evidence export")
      owed := []string{"Whole", "Whole.size"}
      if row.bound != "" {
        owed = append(owed, row.bound)
      }
      for _, target := range owed {
        assertProblemContains(t, messages, "Missing acknowledgement for '"+target+"'")
      }

      assertReported(t, runTodoRule(t, name, source), "Give it a unit.")
      assertReported(t, runSingularRule(t, name, source), "'Whole' (line 2), 'Second' (line 5)")
      assertProblemContains(t, runDocumentedRule(t, name, source, ""), "Missing JSDoc on exported type 'Second'")
      assertNoProblems(t, runReviewRule(t, name, source))
    })
  }
}
