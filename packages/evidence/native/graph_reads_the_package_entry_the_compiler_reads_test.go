package evidence

import "testing"

/**
 * Verifies a package reference starts from the declarations TypeScript reads.
 *
 * Every manifest below is a shape some published package ships. Following
 * another file gathers a population the consumer never imports, and finding
 * none reports an installed package as unresolvable: `@types/node` keeps one
 * `typesVersions` range per older compiler beside its ordinary `types`, and the
 * reference lost the package to a range the compiler skips.
 *
 *  1. Install one package whose files each declare a differently named function.
 *  2. Select it under every manifest shape without acknowledging anything.
 *  3. Assert exactly the function of the file TypeScript reads is owed.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule runs the graph rule with a package reference `sdk` once per manifest; the only missing acknowledgement must name the function the expected entry declares.
 * @evidence contracts/testing.md#independent-expectations Each expected file is authored from TypeScript's resolution rules: a skipped byte order mark, declared `types` before a runtime entry, the first `typesVersions` range admitting the compiler, an exact path before a pattern, the longest prefix among patterns, targets in written order, and the unredirected field when none exists.
 * @evidence contracts/testing.md#distinguishing-cases Because each file declares its own name, a wrong range, a pattern taken literally, a skipped fallback or the runtime entry all owe another function or none. The rows separate a range below the compiler from one admitting it, a missing first target from a missing only target, a declared entry from one derived from `main`, and the package entry from a subpath its barrel re-exports.
 * @evidence contracts/testing.md#execution-ownership TestGraphReadsThePackageEntryTheCompilerReads is a Go unit entry in the native test process; runIndexRule writes each fixture, including the node_modules package, to a temp directory and calls the graph rule directly, with no consumer install or product host.
 */
func TestGraphReadsThePackageEntryTheCompilerReads(t *testing.T) {
  for _, c := range []struct {
    name     string
    manifest string
    owed     string
  }{
    {"bare types", `{"types":"./index.d.ts"}`, "current"},
    {"bare typings", `{"typings":"./index.d.ts"}`, "current"},
    {"byte order mark", prismaByteOrderMark + `{"types":"./index.d.ts"}`, "current"},
    {"types before a source runtime entry", `{"types":"./index.d.ts","exports":{".":"./source.ts"}}`, "current"},
    {"no admitted range", `{"types":"index.d.ts","typesVersions":{"<=5.6":{"*":["old/*"]},"<=5.7":{"*":["old/*"]}}}`, "current"},
    {"first admitted range", `{"types":"index.d.ts","typesVersions":{"<=5.6":{"*":["old/*"]},">=6.0":{"*":["new/*"]},"*":{"*":["old/*"]}}}`, "modern"},
    {"exact path before patterns", `{"types":"index.d.ts","typesVersions":{"*":{"index*":["old/index*"],"index.d.ts":["new/index.d.ts"]}}}`, "modern"},
    {"longest prefix", `{"types":"index.d.ts","typesVersions":{"*":{"*":["old/*"],"index*":["new/index*"],"in*":["old/in*"]}}}`, "modern"},
    {"next target", `{"types":"index.d.ts","typesVersions":{"*":{"*":["absent/*","new/*"]}}}`, "modern"},
    {"no installed target", `{"types":"index.d.ts","typesVersions":{"*":{"*":["absent/*"]}}}`, "current"},
    {"redirected main", `{"main":"./index.js","typesVersions":{"*":{"*":["new/*"]}}}`, "modern"},
    {"redirected subpath", `{"types":"barrel.d.ts","typesVersions":{"*":{"extra":["new/index"]}}}`, "modern"},
  } {
    t.Run(c.name, func(t *testing.T) {
      messages := runIndexRule(t, map[string]string{
        "node_modules/sdk/package.json":   c.manifest,
        "node_modules/sdk/index.d.ts":     "export declare function current(): void;\n",
        "node_modules/sdk/old/index.d.ts": "export declare function legacy(): void;\n",
        "node_modules/sdk/new/index.d.ts": "export declare function modern(): void;\n",
        "node_modules/sdk/source.ts":      "export function source(): void {}\n",
        "node_modules/sdk/barrel.d.ts":    `export * from "sdk/extra";` + "\n",
        "src/view.ts":                     "export function view(): void {}\n",
      }, `{"claims":[{
        "type":"typescript",
        "files":["src/**"],
        "symbol":"function",
        "reference":{"type":"typescript","package":"sdk","symbol":"function"}
      }]}`)
      assertProblemContains(t, messages, "Missing acknowledgement for '"+c.owed+"'")
      if owed := countProblemsContaining(messages, "Missing acknowledgement for"); owed != 1 {
        t.Fatalf("one entry owes one function, but %d are owed: %v", owed, messages)
      }
    })
  }
}
