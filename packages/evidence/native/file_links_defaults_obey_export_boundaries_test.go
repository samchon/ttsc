package evidence

import "testing"

/**
 * Verifies default addresses respect public, star, namespace, and type-only exports.
 *
 * Default identity is a declaration identity, not permission to expose a local
 * binding or value members through a type-only edge.
 *
 * 1. Publish defaults through declaration, alias, and imported-binding forms.
 * 2. Assert legitimate public addresses and namespace forwarding resolve.
 * 3. Reject default-only local names, ordinary star defaults, and type-only
 *    values, each for its own reason.
 *
 * @evidence contracts/testing.md#behavioral-verification Ten t.Run rows build api/value.ts, api/index.ts and a review.md `@link` under a root-`api` reference through newFileLinkFixture; the rows that must resolve (a re-exported default class, a namespace-forwarded default, a type-only default class address, and an imported default) must give no diagnostics, and the rows that must fail (a private local, named-default and star-default forms, a type-only default member, a specifier-level type member, and a type-imported default) must give the diagnostic that names their cause.
 * @evidence contracts/testing.md#independent-expectations The refused text of each row is an authored table from TypeScript's export rules: a default is a declaration identity that does not expose a local binding through a star export or value members through a type-only edge. Each refused row names the literal cause: no public export of that name, a member that the type-only export of its own file withholds, or an importing export that exposes no value.
 * @evidence contracts/testing.md#distinguishing-cases Ten named rows cover declaration, alias, imported-binding, namespace and type-only default forms, each with an allowed twin or counterpart; a resolver that ignored type-only or star boundaries would flip at least one row.
 * @evidence contracts/testing.md#execution-ownership TestFileLinksDefaultsObeyExportBoundaries is a Go unit entry in the native test process that owns ten t.Run rows; each drives graphRule.Check through newFileLinkFixture over files in memory, with no consumer install or product host.
 */
func TestFileLinksDefaultsObeyExportBoundaries(t *testing.T) {
  for _, test := range []struct {
    name, source, barrel, target, symbol string
    refused                              string
  }{
    {"local default", "class Target { static property = 1; } export default Target;", "export { default } from './value';", "default.property", "property", ""},
    {"private local", "class Target { static property = 1; } export default Target;", "export * from './value';", "Target.property", "property", "the module exports no declaration named 'Target'"},
    {"named default local", "export default class Target { static property = 1; }", "export * from './value';", "Target.property", "property", "the module exports no declaration named 'Target'"},
    {"star default", "export default class { static property = 1; }", "export * from './value';", "default.property", "property", "the module exports no declaration named 'default'"},
    {"namespace default", "export default class { static property = 1; }", "export * as ns from './value';", "ns.default.property", "property", ""},
    {"type default class", "class Target { static property = 1; } export type { Target as default };", "export { default } from './value';", "default", "type", ""},
    {"type default member", "class Target { static property = 1; } export type { Target as default };", "export { default } from './value';", "default.property", "property", "the member is not exposed as a supported public evidence unit"},
    {"specifier type member", "class Target { static property = 1; } export { type Target as default };", "export { default } from './value';", "default.property", "property", "the member is not exposed as a supported public evidence unit"},
    {"imported default", "export class Target { static property = 1; }", "import { Target } from './value'; export default Target;", "default.property", "property", ""},
    {"type imported default", "export class Target { static property = 1; }", "import type { Target } from './value'; export default Target;", "default.property", "property", "this export exposes no value through which the member can be addressed"},
  } {
    t.Run(test.name, func(t *testing.T) {
      fixture := newFileLinkFixture(t, map[string]string{"api/value.ts": test.source, "api/index.ts": test.barrel, "review.md": "## Review\n<!-- @link api/index.ts#" + test.target + " Reads the selected declaration. -->\n"}, `{"claims":[{"type":"markdown","files":["review.md"],"symbol":"h2","reference":{"type":"typescript","root":"api","files":["index.ts"],"symbol":"`+test.symbol+`"}}]}`)
      messages := fixture.check()
      if test.refused == "" {
        assertNoProblems(t, messages)
      } else {
        assertProblemContains(t, messages, test.refused)
      }
    })
  }
}
