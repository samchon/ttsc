package evidence

import "testing"

/**
 * Verifies a relative re-export reaches the file TypeScript reads for it.
 *
 * The sources are absent from the Program, so only the spelling decides. An
 * emitted extension stands for the sources that can emit it, and a specifier
 * that ends in a dot segment or a slash means a directory: `export * from ".."`
 * was once looked up as a package, and `./x.jsx` as a file without a source.
 *
 * 1. Re-export one interface below a declared root under each spelling.
 * 2. Put the emitted file, or a file the spelling must not mean, beside it.
 * 3. Require the link to answer for the property that is owed without it.
 *
 * @evidence contracts/testing.md#behavioral-verification Every t.Run row writes api/deep/entry.ts with `export { Target } from '<specifier>'`, the source that owns `interface Target { property }` and a decoy without it; graphRule.Check over the link `#Target.property` must give no diagnostics, and without the link it must owe the property `Target.property`.
 * @evidence contracts/testing.md#independent-expectations Each source is authored from TypeScript's resolution rules: an emitted extension maps to the sources of its module format, and a trailing dot segment or slash reads the index file of the directory.
 * @evidence contracts/testing.md#distinguishing-cases Each emitted extension meets each of its source extensions beside the emitted file or a source of another format. `.`, `..`, `../` and `../value/` meet a file with the directory's own name, and `../value` prefers exactly that file.
 * @evidence contracts/testing.md#execution-ownership TestFileLinksResolveEmittedSpecifiersToTypeScript is a Go unit entry in the native test process; each row drives graphRule.Check through newFileLinkFixture over files in memory, with no consumer install or product host.
 */
func TestFileLinksResolveEmittedSpecifiersToTypeScript(t *testing.T) {
  for _, test := range []struct{ specifier, source, decoy string }{
    {"../value.js", "value.ts", "value.js"},
    {"../value.js", "value.tsx", "value.js"},
    {"../value.js", "value.d.ts", "value.js"},
    {"../value.jsx", "value.tsx", "value.ts"},
    {"../value.jsx", "value.ts", "value.jsx"},
    {"../value.jsx", "value.d.ts", "value.jsx"},
    {"../value.mjs", "value.mts", "value.ts"},
    {"../value.mjs", "value.d.mts", "value.ts"},
    {"../value.cjs", "value.cts", "value.ts"},
    {"../value.cjs", "value.d.cts", "value.ts"},
    {"../value", "value.ts", "value/index.ts"},
    {"../value/", "value/index.ts", "value.ts"},
    {".", "deep/index.ts", "deep.ts"},
    {"./", "deep/index.ts", "deep.ts"},
    {"..", "index.ts", "deep/index.ts"},
    {"../", "index.ts", "deep/index.ts"},
    {"../value/.", "value/index.ts", "value.ts"},
    {"../value/nested/..", "value/index.ts", "value.ts"},
  } {
    t.Run(test.specifier+" to "+test.source, func(t *testing.T) {
      fixture := newFileLinkFixture(t, map[string]string{
        "api/deep/entry.ts":  "export { Target } from '" + test.specifier + "';",
        "api/" + test.source: "export interface Target { property: number; }",
        "api/" + test.decoy:  "export {};",
      }, "")
      assertSatisfied(t, fixture.rerun, map[string]string{
        "review.md": "## Review\n<!-- @link api/deep/entry.ts#Target.property Reads the field. -->\n",
      }, `{"claims":[{"type":"markdown","files":["review.md"],"symbol":"h2","reference":{"type":"typescript","root":"api","files":["deep/entry.ts"],"symbol":"property"}}]}`, owedUnit{"TypeScript property", "Target.property"})
    })
  }
}
