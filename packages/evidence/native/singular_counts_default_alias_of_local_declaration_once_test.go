package evidence

import (
  "testing"
)

/**
 * Verifies identity counting through a default alias: a default export of a
 * local declaration adds no second identity.
 *
 * `export default something` exposes the name `default`, which names no
 * identity. Counting public names rather than identities would report this
 * file, and the plugin's own entry point uses exactly this shape.
 *
 *  1. Export a const and a function binding, and default-export each.
 *  2. Run the rule against files named after the bindings and require silence.
 *  3. Add a second export beside one of them and require it to be reported.
 *
 * @evidence contracts/testing.md#behavioral-verification runSingularRule accepts a const that is exported by name and by default, for an object and for a function value, and reports a second export added beside the alias, with its name and line.
 * @evidence contracts/testing.md#independent-expectations `export default something` exposes the name `default`, which names no identity. Counting public names rather than identities would report the first two files, and the plugin's own entry point uses this shape.
 * @evidence contracts/testing.md#distinguishing-cases The added export is the negative twin: a rule that ignores every file with a default export would pass the two silent files and miss it.
 * @evidence contracts/testing.md#execution-ownership TestSingularCountsDefaultAliasOfLocalDeclarationOnce runs as a Go unit entry in the native package. runSingularRule executes in that process; its fixture files and parsed ASTs are inputs to the owning rules, without installing a consumer or launching a product host.
 */
func TestSingularCountsDefaultAliasOfLocalDeclarationOnce(t *testing.T) {
  assertNoProblems(t, runSingularRule(t, "src/evidence.ts", `
export const evidence = { name: "evidence" };
export default evidence;
`))
  const handler = `
export const handler = (): void => {};
export default handler;
`
  assertNoProblems(t, runSingularRule(t, "src/handler.ts", handler))
  messages := runSingularRule(t, "src/handler.ts", handler+"export const second = 2;\n")
  assertReported(t, messages, "declares exactly one public identity")
  assertReported(t, messages, "'second' (line 4)")
}
