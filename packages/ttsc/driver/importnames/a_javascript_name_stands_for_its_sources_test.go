package importnames

import (
  "slices"
  "testing"
)

// TestAJavaScriptNameStandsForItsSources verifies the names TypeScript tries for
// a path that ends like a JavaScript file.
//
// The lint host and Evidence once had a table each, and one of them ended the
// search too early (samchon/ttsc#4002). Both left out that `.js` and `.jsx`
// stand for each other (samchon/ttsc#4041).
//
//  1. Ask for a path with each JavaScript extension, and for one with
//     backslashes, and require its TypeScript and its JavaScript files.
//  2. Ask for paths whose ending only looks like one of them, and require no
//     name.
//
// @evidence contracts/testing.md#behavioral-verification The names that the hosts look for are compared, with their order.
// @evidence contracts/testing.md#independent-expectations The authored order is that of the cases of tryAddingExtensions in the compiler's resolver.
// @evidence contracts/testing.md#distinguishing-cases Each extension has its own order. A dotted name, an upper-case extension, a dotted folder, a TypeScript file and a path without a dot stand for nothing else.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over strings.
func TestAJavaScriptNameStandsForItsSources(t *testing.T) {
  type names struct{ typeScript, javaScript []string }
  for file, want := range map[string]names{
    "/src/main.js":      {[]string{"/src/main.ts", "/src/main.tsx", "/src/main.d.ts"}, []string{"/src/main.js", "/src/main.jsx"}},
    "/src/main.jsx":     {[]string{"/src/main.tsx", "/src/main.ts", "/src/main.d.ts"}, []string{"/src/main.jsx", "/src/main.js"}},
    "/src/main.mjs":     {[]string{"/src/main.mts", "/src/main.d.mts"}, []string{"/src/main.mjs"}},
    "/src/main.cjs":     {[]string{"/src/main.cts", "/src/main.d.cts"}, []string{"/src/main.cjs"}},
    `D:\src\a.b.js`:     {[]string{`D:\src\a.b.ts`, `D:\src\a.b.tsx`, `D:\src\a.b.d.ts`}, []string{`D:\src\a.b.js`, `D:\src\a.b.jsx`}},
    "/src/user.service": {},
    "/src/main.JS":      {},
    "/src.js/main":      {},
    `D:\src.js\main`:    {},
    "/src/main.ts":      {},
    "/src/main":         {},
  } {
    if got := TypeScriptSources(file); !slices.Equal(got, want.typeScript) {
      t.Errorf("%s stands for the TypeScript files %q, want %q", file, got, want.typeScript)
    }
    if got := JavaScriptSources(file); !slices.Equal(got, want.javaScript) {
      t.Errorf("%s stands for the JavaScript files %q, want %q", file, got, want.javaScript)
    }
  }
}
