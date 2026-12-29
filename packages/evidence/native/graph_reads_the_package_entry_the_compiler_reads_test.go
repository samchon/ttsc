package evidence

import (
  "encoding/json"
  "testing"
)

/**
 * Verifies a package reference starts from the declarations its manifest names.
 *
 * Every manifest below is a shape some published package ships. Following
 * another file gathers a population the consumer never imports, and finding
 * none reports an installed package as unresolvable: `@types/node` keeps one
 * `typesVersions` range per older compiler beside its ordinary `types`, and the
 * reference lost the package to a range the compiler skips.
 *
 *  1. Install one package whose files each declare a differently named function.
 *  2. Select it under every manifest shape without acknowledging anything.
 *  3. Assert exactly the function of the file that the documented order of
 *     channels selects is owed.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule runs the graph rule with a package reference `sdk` once per manifest; the only missing acknowledgement must name the function the expected entry declares.
 * @evidence contracts/testing.md#independent-expectations The order of the channels is the contract that ITtscEvidenceGraphTypeScriptReference documents for `package`: a path below a `types` condition, whatever condition stands around or before it, then `typings` or `types`, then a runtime entry that is TypeScript. The compiler itself takes conditions as written and `exports` before `types`. Within a channel TypeScript's resolution decides: a skipped byte order mark, the first `typesVersions` range admitting the compiler, an exact path before a pattern, the longest prefix among patterns, targets in written order, the unredirected field when none exists, an admitted range for `types@`, and a `*` that may stand for nothing.
 * @evidence contracts/testing.md#distinguishing-cases Because each file declares its own name, a wrong range, a pattern taken literally, a skipped fallback or the runtime entry all owe another function or none. Both fields together name different files, and an empty one leaves the answer to the other. The rows separate a range below the compiler from one admitting it, a missing first target from a missing only target, a declared entry from one derived from `main`, and the package entry from a subpath its barrel re-exports. Conditions stand at the root of the map and below a subpath, in every nesting, and an emitted target leaves the answer to a source `main`. A pattern that leaves nothing for its `*` matches, at its end and inside, and one whose prefix and suffix overlap in the name does not.
 * @evidence contracts/testing.md#execution-ownership TestGraphReadsThePackageEntryTheCompilerReads is a Go unit entry in the native test process; runIndexRule holds each fixture, including the node_modules package, in memory and calls the graph rule directly, with no consumer install or product host.
 */
func TestGraphReadsThePackageEntryTheCompilerReads(t *testing.T) {
  for _, c := range []struct {
    name     string
    manifest string
    owed     string
  }{
    {"bare types", `{"types":"./index.d.ts"}`, "current"},
    {"bare typings", `{"typings":"./index.d.ts"}`, "current"},
    {"typings before types", `{"types":"./old/index.d.ts","typings":"./new/index.d.ts"}`, "modern"},
    {"empty typings", `{"types":"./index.d.ts","typings":""}`, "current"},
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
    {"overlapping pattern", `{"types":"index.d.ts","typesVersions":{"*":{"index.d*.d.ts":["old/index.d.ts"],"in*":["new/in*"]}}}`, "modern"},
    {"redirected index without an entry field", `{"typesVersions":{"*":{"index":["new/index"]}}}`, "modern"},
    {"types condition of the entry", `{"types":"./index.d.ts","exports":{".":{"default":"./source.ts","types":"./new/index.d.ts"}}}`, "modern"},
    {"types condition without a subpath", `{"types":"./index.d.ts","exports":{"types":"./new/index.d.ts","default":"./source.ts"}}`, "modern"},
    {"types below import", `{"exports":{".":{"default":{"types":"./old/index.d.ts"},"import":{"types":"./new/index.d.ts"}}}}`, "modern"},
    {"types below default", `{"exports":{".":{"require":{"types":"./old/index.d.ts"},"default":{"types":"./new/index.d.ts"}}}}`, "modern"},
    {"types below require alone", `{"exports":{".":{"require":{"types":"./new/index.d.ts","default":"./index.js"}}}}`, "modern"},
    {"types below node alone", `{"exports":{".":{"node":{"types":"./new/index.d.ts"},"default":"./index.js"}}}`, "modern"},
    {"types per module kind", `{"exports":{".":{"types":{"require":"./old/index.d.ts","import":"./new/index.d.ts"},"default":"./source.ts"}}}`, "modern"},
    {"types within types", `{"exports":{".":{"types":{"import":{"types":"./new/index.d.ts"}}}}}`, "modern"},
    {"first admitted types range", `{"exports":{".":{"types@<=5.6":"./old/index.d.ts","types@>=6.0":"./new/index.d.ts","types":"./index.d.ts"}}}`, "modern"},
    {"no admitted types range", `{"exports":{".":{"types@<=5.6":"./old/index.d.ts","types":"./index.d.ts"}}}`, "current"},
    {"source as the whole map", `{"exports":"./source.ts"}`, "source"},
    {"source condition without a subpath", `{"exports":{"require":"./index.js","import":"./source.ts"}}`, "source"},
    {"source below a condition", `{"exports":{".":{"node":{"import":"./source.ts"}}}}`, "source"},
    {"emitted target before a source main", `{"exports":{".":"./index.js"},"main":"./source.ts"}`, "source"},
    {"source main alone", `{"main":"./source.ts"}`, "source"},
    {"types of a subpath", `{"types":"./barrel.d.ts","exports":{"./extra":{"types":"./new/index.d.ts"},"./*":{"types":"./old/index.d.ts"}}}`, "modern"},
    {"source of a subpath", `{"types":"./barrel.d.ts","exports":{"./extra":"./source.ts"}}`, "source"},
    {"pattern of a subpath", `{"types":"./barrel.d.ts","exports":{"./*":"./deep/*.d.ts"}}`, "deep"},
    {"longest pattern of a subpath", `{"types":"./barrel.d.ts","exports":{"./*.js":{"types":"./old/index.d.ts"},"./*":{"types":"./old/index.d.ts"},"./ex*":{"types":"./deep/ex*.d.ts"},"./*a":{"types":"./old/index.d.ts"}}}`, "deep"},
    {"pattern that ends where the subpath does", `{"types":"./barrel.d.ts","exports":{"./extra*":{"types":"./old/index.d.ts"},"./*":{"types":"./deep/*.d.ts"}}}`, "legacy"},
    {"pattern around nothing", `{"types":"./barrel.d.ts","exports":{"./ext*ra":{"types":"./old/index.d.ts"},"./*":{"types":"./deep/*.d.ts"}}}`, "legacy"},
    {"pattern whose ends overlap in the subpath", `{"types":"./barrel.d.ts","exports":{"./ext*tra":{"types":"./old/index.d.ts"},"./*":{"types":"./deep/*.d.ts"}}}`, "deep"},
    {"subpath without a map", `{"types":"./barrel.d.ts"}`, "plain"},
  } {
    t.Run(c.name, func(t *testing.T) {
      messages := runIndexRule(t, map[string]string{
        "node_modules/sdk/package.json":    c.manifest,
        "node_modules/sdk/index.d.ts":      "export declare function current(): void;\n",
        "node_modules/sdk/old/index.d.ts":  "export declare function legacy(): void;\n",
        "node_modules/sdk/new/index.d.ts":  "export declare function modern(): void;\n",
        "node_modules/sdk/source.ts":       "export function source(): void {}\n",
        "node_modules/sdk/barrel.d.ts":     `export * from "sdk/extra";` + "\n",
        "node_modules/sdk/extra.d.ts":      "export declare function plain(): void;\n",
        "node_modules/sdk/deep/extra.d.ts": "export declare function deep(): void;\n",
        "src/view.ts":                      "export function view(): void {}\n",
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
  // Patterns with one prefix are decided by their length. A map yields its
  // keys in a random order, so the question is asked until chance is ruled out.
  patterns := map[string]json.RawMessage{"./*": nil, "./*a": nil, "./*ra": nil, "./*xtra": json.RawMessage(`"longest"`)}
  for range 64 {
    if target, matched := exportsSubpath(patterns, "./extra"); string(target) != `"longest"` || matched != "e" {
      t.Fatalf("the longest key lost to a shorter one: %q for %q", target, matched)
    }
  }
}
