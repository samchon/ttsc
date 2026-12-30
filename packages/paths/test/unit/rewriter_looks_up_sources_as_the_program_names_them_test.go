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
// spelling. A require call goes without a question to the compiler where the
// lookup is sure, so it may be sure only where nothing beside the source can
// change the compiler's answer.
//
//  1. Index sources with a shared stem, JavaScript-only stems and every lookup
//     form, below the root of each platform.
//  2. Look them up on a case-sensitive host, by stem and by names with an
//     extension, and compare the source and whether the lookup is sure.
//  3. Look up differently cased names on both kinds of host.
//
// @evidence contracts/testing.md#behavioral-verification An ambiguous stem resolves to .ts before .tsx and .js, also when it is written with .js, a JavaScript-only stem to its .js file and a JavaScript-only directory to its index.js. An emitted name resolves to the source of its own module format or to nothing. Differently cased exact, extensionless, .mts and directory names return the indexed source on a case-insensitive host and nothing on a sensitive one. Only a TypeScript name of the file itself and an omitted .ts, .tsx or .js are sure.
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

    for candidate, want := range map[string]struct {
      name string
      sure bool
    }{
      "/ambiguous":            {"/ambiguous.ts", true},
      "/ambiguous.js":         {"/ambiguous.ts", false},
      "/legacy":               {"/legacy.js", true},
      "/legacy.js":            {"/legacy.js", false},
      "/directory-of-js":      {"/directory-of-js/index.js", false},
      "/pair.js":              {"/pair.ts", false},
      "/pair.jsx":             {"/pair.tsx", false},
      "/pair.mjs":             {"/pair.mts", false},
      "/pair.cjs":             {"/pair.cts", false},
      "/pair.tsx":             {"/pair.tsx", true},
      "/pair.d.mts":           {"/pair.mts", false},
      "/extensionless.ts":     {"/extensionless.tsx", false},
      "/explicit":             {"/explicit.mts", false},
      "/ambiguous.mjs":        {},
      "/ambiguous.cjs":        {},
      "/none":                 {},
      "/directory/../exact":   {"/exact.ts", true},
      `\directory\..\pair.js`: {"/pair.ts", false},
    } {
      source, sure := pathsLookupSource(sensitive, src+candidate)
      if got := names[source]; got != want.name || sure != want.sure {
        t.Errorf("%s leads to %q, sure %t, want %q, %t", src+candidate, got, sure, want.name, want.sure)
      }
    }
    for candidate, want := range map[string]string{
      "/SRC/EXACT.TS":      "/exact.ts",
      "/SRC/EXTENSIONLESS": "/extensionless.tsx",
      "/SRC/EXPLICIT.MTS":  "/explicit.mts",
      "/SRC/DIRECTORY":     "/directory/index.cts",
    } {
      if source, _ := pathsLookupSource(insensitive, root+candidate); names[source] != want {
        t.Errorf("%s on a case-insensitive host leads to %q, want %q", root+candidate, names[source], want)
      }
      if source, _ := pathsLookupSource(sensitive, root+candidate); source != nil {
        t.Errorf("%s on a case-sensitive host leads to %q", root+candidate, names[source])
      }
    }
  }
}
