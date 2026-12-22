package paths_test

import (
  "strings"
  "testing"
)

// TestRewriterLooksUpSourcesAsTheProgramNamesThem verifies which Program source
// a paths target names, by extension order and by the host's case rule.
//
// A target usually omits the extension, and several sources can share its stem.
// The answer must follow the compiler's order, not the map's, and must include
// the JavaScript sources of an allowJs project. A host that treats paths
// differing in case as one file must find the source, under the spelling the
// Program gave it.
//
// 1. Index sources with a shared stem, JavaScript-only stems and every lookup form.
// 2. Look them up by stem on a case-sensitive host.
// 3. Look up differently cased names on both kinds of host.
//
// @evidence contracts/testing.md#behavioral-verification An ambiguous stem resolves to .ts before .tsx and .js, a JavaScript-only stem to its .js file and a JavaScript-only directory to its index.js. An emitted name resolves to the source of its own module format or to nothing. Differently cased exact, extensionless, .mts and directory names return the indexed spelling on a case-insensitive host and nothing on a sensitive one.
// @evidence contracts/testing.md#independent-expectations TypeScript probes its own extensions before JavaScript ones and a file before a directory index. Every expected path is an authored source name. The index keys come from the driver's sourceKey, so an error shared by key and lookup is left to the linked-program cases.
// @evidence contracts/testing.md#distinguishing-cases The ambiguous stem has all three competitors, while each JavaScript stem has none. One stem exists in all four TypeScript extensions, so .js, .jsx, .mjs and .cjs must part, and .mjs and .cjs find nothing beside sources of the other formats. The same four names are asked of both hosts, so only the case rule separates success from absence.
// @evidence contracts/testing.md#execution-ownership lookupSource runs in the Go test process on synthetic maps. strings.ToLower stands for a case-insensitive host; no file, Program or volume is involved.
func TestRewriterLooksUpSourcesAsTheProgramNamesThem(t *testing.T) {
  const src = "/Repo/src"
  insensitive := &pathsRewriter{canonicalFileName: strings.ToLower, sourceFiles: map[string]string{}}
  sensitive := &pathsRewriter{sourceFiles: map[string]string{}}
  for _, name := range []string{
    "/ambiguous.js", "/ambiguous.ts", "/ambiguous.tsx",
    "/legacy.js", "/directory-of-js/index.js",
    "/exact.ts", "/extensionless.tsx", "/explicit.mts", "/directory/index.cts",
    "/pair.ts", "/pair.tsx", "/pair.mts", "/pair.cts",
  } {
    for _, rewriter := range []*pathsRewriter{insensitive, sensitive} {
      rewriter.sourceFiles[pathsSourceKey(rewriter, src+name)] = src + name
    }
  }

  for candidate, want := range map[string]string{
    "/ambiguous":       "/ambiguous.ts",
    "/legacy":          "/legacy.js",
    "/directory-of-js": "/directory-of-js/index.js",
    "/pair.js":         "/pair.ts",
    "/pair.jsx":        "/pair.tsx",
    "/pair.mjs":        "/pair.mts",
    "/pair.cjs":        "/pair.cts",
  } {
    if source, ok := pathsLookupSource(sensitive, src+candidate); !ok || source != src+want {
      t.Errorf("%s: source=%q ok=%v, want %s", candidate, source, ok, want)
    }
  }
  for _, candidate := range []string{"/ambiguous.mjs", "/ambiguous.cjs"} {
    if source, ok := pathsLookupSource(sensitive, src+candidate); ok {
      t.Errorf("%s resolved to %q of another module format", candidate, source)
    }
  }
  for candidate, want := range map[string]string{
    "/Repo/SRC/EXACT.TS":      "/exact.ts",
    "/Repo/SRC/EXTENSIONLESS": "/extensionless.tsx",
    "/Repo/SRC/EXPLICIT.MTS":  "/explicit.mts",
    "/Repo/SRC/DIRECTORY":     "/directory/index.cts",
  } {
    if source, ok := pathsLookupSource(insensitive, candidate); !ok || source != src+want {
      t.Errorf("%s on a case-insensitive host: source=%q ok=%v, want %s", candidate, source, ok, want)
    }
    if source, ok := pathsLookupSource(sensitive, candidate); ok {
      t.Errorf("%s on a case-sensitive host resolved to %q", candidate, source)
    }
  }
}
