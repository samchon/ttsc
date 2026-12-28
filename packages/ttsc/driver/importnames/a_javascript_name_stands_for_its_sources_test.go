package importnames

import (
  "slices"
  "testing"
)

// TestAJavaScriptNameStandsForItsSources verifies the names TypeScript tries for
// a path that ends like a JavaScript file.
//
// The lint host and Evidence once had a table each, and one of them ended the
// search too early (samchon/ttsc#4002).
//
//  1. Ask for a path with each JavaScript extension, and for one with
//     backslashes.
//  2. Ask for paths whose ending only looks like one of them, and require no
//     name.
//
// @evidence contracts/testing.md#behavioral-verification The names that both hosts look for are compared, with their order.
// @evidence contracts/testing.md#independent-expectations The authored order is that of the cases of tryAddingExtensions in the compiler's resolver.
// @evidence contracts/testing.md#distinguishing-cases Each extension has its own order. A dotted name, an upper-case extension, a dotted folder, a TypeScript file and a path without a dot stand for nothing else.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over strings.
func TestAJavaScriptNameStandsForItsSources(t *testing.T) {
  for file, want := range map[string][]string{
    "/src/main.js":      {"/src/main.ts", "/src/main.tsx", "/src/main.d.ts"},
    "/src/main.jsx":     {"/src/main.tsx", "/src/main.ts", "/src/main.d.ts"},
    "/src/main.mjs":     {"/src/main.mts", "/src/main.d.mts"},
    "/src/main.cjs":     {"/src/main.cts", "/src/main.d.cts"},
    `D:\src\a.b.js`:     {`D:\src\a.b.ts`, `D:\src\a.b.tsx`, `D:\src\a.b.d.ts`},
    "/src/user.service": nil,
    "/src/main.JS":      nil,
    "/src.js/main":      nil,
    `D:\src.js\main`:    nil,
    "/src/main.ts":      nil,
    "/src/main":         nil,
  } {
    if got := TypeScriptSources(file); !slices.Equal(got, want) {
      t.Errorf("%s stands for %q, want %q", file, got, want)
    }
  }
}
