package paths_test

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestRewriterLooksUpSourcesAsTheProgramNamesThem verifies which Program source
// a paths target names, by extension order and by the host's case rule.
//
// A target usually omits the extension, and several sources can share its stem.
// The answer must follow the compiler's order, not the map's, and must include
// the JavaScript sources of an allowJs project. A host that treats paths
// differing in case as one file must find the source, whatever the target's
// spelling.
//
//  1. Index sources with a shared stem, JavaScript-only stems and every lookup
//     form, below the root of each platform.
//  2. Look them up by stem on a case-sensitive host.
//  3. Look up differently cased names on both kinds of host.
//
// @evidence contracts/testing.md#behavioral-verification An ambiguous stem resolves to .ts before .tsx and .js, a JavaScript-only stem to its .js file and a JavaScript-only directory to its index.js. An emitted name resolves to the source of its own module format or to nothing. Differently cased exact, extensionless, .mts and directory names return the indexed source on a case-insensitive host and nothing on a sensitive one.
// @evidence contracts/testing.md#independent-expectations TypeScript probes its own extensions before JavaScript ones and a file before a directory index. Every expected source is one that the case authored. The index keys come from the driver's sourceKey, so an error shared by key and lookup is left to the linked-program cases.
// @evidence contracts/testing.md#distinguishing-cases The ambiguous stem has all three competitors, while each JavaScript stem has none. One stem exists in all four TypeScript extensions, so .js, .jsx, .mjs and .cjs must part, and .mjs and .cjs find nothing beside sources of the other formats. The same four names are asked of both hosts, so only the case rule separates success from absence.
// @evidence contracts/testing.md#execution-ownership lookupSource runs in the Go test process on synthetic maps. The roots of POSIX, a Windows volume and a Windows share are literals, and no file, Program or volume is involved.
func TestRewriterLooksUpSourcesAsTheProgramNamesThem(t *testing.T) {
  for _, root := range []string{"/Repo", "C:/Repo", "//Server/Share/Repo"} {
    src := root + "/src"
    insensitive := &pathsRewriter{caseSensitivity: shimtspath.CaseInsensitive, sourceFiles: map[string]*shimast.SourceFile{}}
    sensitive := &pathsRewriter{caseSensitivity: shimtspath.CaseSensitive, sourceFiles: map[string]*shimast.SourceFile{}}
    // names tells the sources apart, and answers "" for a lookup without a result.
    names := map[*shimast.SourceFile]string{}
    for _, name := range []string{
      "/ambiguous.js", "/ambiguous.ts", "/ambiguous.tsx",
      "/legacy.js", "/directory-of-js/index.js",
      "/exact.ts", "/extensionless.tsx", "/explicit.mts", "/directory/index.cts",
      "/pair.ts", "/pair.tsx", "/pair.mts", "/pair.cts",
    } {
      source := &shimast.SourceFile{}
      names[source] = name
      for _, rewriter := range []*pathsRewriter{insensitive, sensitive} {
        rewriter.sourceFiles[pathsSourceKey(rewriter, src+name)] = source
      }
    }

    for candidate, want := range map[string]string{
      "/ambiguous":            "/ambiguous.ts",
      "/legacy":               "/legacy.js",
      "/directory-of-js":      "/directory-of-js/index.js",
      "/pair.js":              "/pair.ts",
      "/pair.jsx":             "/pair.tsx",
      "/pair.mjs":             "/pair.mts",
      "/pair.cjs":             "/pair.cts",
      "/ambiguous.mjs":        "",
      "/ambiguous.cjs":        "",
      "/none":                 "",
      "/directory/../exact":   "/exact.ts",
      `\directory\..\pair.js`: "/pair.ts",
    } {
      if got := names[pathsLookupSource(sensitive, src+candidate)]; got != want {
        t.Errorf("%s leads to %q, want %q", src+candidate, got, want)
      }
    }
    for candidate, want := range map[string]string{
      "/SRC/EXACT.TS":      "/exact.ts",
      "/SRC/EXTENSIONLESS": "/extensionless.tsx",
      "/SRC/EXPLICIT.MTS":  "/explicit.mts",
      "/SRC/DIRECTORY":     "/directory/index.cts",
    } {
      if got := names[pathsLookupSource(insensitive, root+candidate)]; got != want {
        t.Errorf("%s on a case-insensitive host leads to %q, want %q", root+candidate, got, want)
      }
      if got := names[pathsLookupSource(sensitive, root+candidate)]; got != "" {
        t.Errorf("%s on a case-sensitive host leads to %q", root+candidate, got)
      }
    }
  }
}
