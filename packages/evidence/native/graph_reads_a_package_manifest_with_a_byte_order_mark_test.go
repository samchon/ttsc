package evidence

import "testing"

/**
 * Verifies a package reference reads an installed manifest that starts with a
 * UTF-8 byte order mark.
 *
 * An editor or Windows PowerShell 5 can write the mark, and Node and
 * TypeScript skip it when they read the manifest. Decoding the raw bytes failed
 * instead, so the package lost its declared `types` and the reference could
 * not reach the declarations its imports resolve to (samchon/ttsc#1945).
 *
 *  1. Install `@org/api` with a marked manifest whose `types` names the only
 *     entry that declares its function.
 *  2. Acknowledge that function from a view.
 *  3. Assert silence, which is reachable only through the manifest's `types`.
 *
 * @evidence contracts/testing.md#behavioral-verification runIndexRule runs the graph rule with a function claim over src/views/** and a package reference `@org/api` whose manifest starts with U+FEFF and declares `types: ./lib/index.d.ts`; a view cites `{@link api.get}`; assertNoProblems requires an empty list.
 * @evidence contracts/testing.md#independent-expectations Node and TypeScript skip a leading byte order mark in package.json, so the manifest's `types` locates the package's declarations; nothing else in the package names an entry.
 * @evidence contracts/testing.md#distinguishing-cases The declarations live only below `lib`, where nothing but the manifest points, so an undecoded manifest leaves the reference without its population and reports it; the unmarked manifest is owned by TestGraphPrefersDeclaredTypesOverATypeScriptRuntimeEntry.
 * @evidence contracts/testing.md#execution-ownership TestGraphReadsAPackageManifestWithAByteOrderMark is a Go unit entry in the native test process; runIndexRule writes the fixtures, including the node_modules package, to a temp directory and calls the graph rule directly.
 */
func TestGraphReadsAPackageManifestWithAByteOrderMark(t *testing.T) {
  assertNoProblems(t, runIndexRule(t, map[string]string{
    "node_modules/@org/api/package.json": prismaByteOrderMark + `{
  "name": "@org/api",
  "types": "./lib/index.d.ts"
}`,
    "node_modules/@org/api/lib/index.d.ts": "export declare function get(): void;\n",
    "src/views/detail.ts": `
import type * as api from "@org/api";

/** @evidence {@link api.get} Renders this operation's response. */
export function detail(): void {}
`,
  }, `{"claims":[{
    "type":"typescript",
    "files":["src/views/**"],
    "symbol":"function",
    "reference":{"type":"typescript","package":"@org/api","symbol":"function"}
  }]}`))
}
