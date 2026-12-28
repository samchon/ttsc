package compiler

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs/vfstest"
)

// TestResolutionDigestsCoverTypeDirectives verifies the stored proof of a
// file's bindings changes when a type directive leads elsewhere.
//
// The file's own text is the same then. A proof without the directives would
// restore diagnostics that were computed against another package.
//
//  1. Resolve one directive to a package, to another package and to nothing.
//  2. Require three digests, and the same one for an equal resolution.
//  3. Require another digest for another file with an equal directive.
//
// @evidence contracts/testing.md#behavioral-verification Computes the digest the state stores from the resolutions of loaded Programs.
// @evidence contracts/testing.md#independent-expectations Only equality and difference are asserted, and the authored disks fix both.
// @evidence contracts/testing.md#distinguishing-cases The three disks share the text of the reading file and differ in the directive's target alone.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over in-memory projects.
func TestResolutionDigestsCoverTypeDirectives(t *testing.T) {
  digests := func(types ...string) (uint64, uint64) {
    files := map[string]any{
      "/project/tsconfig.json": `{"compilerOptions":{"noLib":true,"types":[]},"files":["main.ts","twin.ts"]}`,
      "/project/main.ts":       "/// <reference types=\"ambient\" />\nexport {};\n",
      "/project/twin.ts":       "/// <reference types=\"ambient\" />\nexport {};\n",
    }
    for _, name := range types {
      files[name] = "declare const ambient: number;\n"
    }
    resolutions := ResolutionsOf(loadMemoryProgram(t, vfstest.FromMap(files, tspath.CaseSensitive), "/project/tsconfig.json", false))
    var encoder bindingEncoder
    return encoder.digest(resolutions, "/project/main.ts"), encoder.digest(resolutions, "/project/twin.ts")
  }
  near, twin := digests("/project/node_modules/@types/ambient/index.d.ts")
  again, _ := digests("/project/node_modules/@types/ambient/index.d.ts")
  far, _ := digests("/node_modules/@types/ambient/index.d.ts")
  none, _ := digests()
  if near != again {
    t.Errorf("an equal resolution has the digests %x and %x", near, again)
  }
  if near == far || near == none || far == none || near == twin {
    t.Errorf("the digests %x, %x, %x and %x are not all different", near, far, none, twin)
  }
}
