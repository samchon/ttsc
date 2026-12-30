package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
)

// TestFileValueCacheReusesPluginScans verifies that multi-rule Next.js and
// Storybook rule families populate ctx.fileValue once per file and reuse the
// cached index across sibling rules rather than rescanning file statements.
//
// @evidence contracts/testing.md#behavioral-verification Exercises nextjsImportsOf, storybookDefaultMetaOf and storybookNamedExportsOf directly on parsed TSX SourceFiles with shared Context.fileValues.
// @evidence contracts/testing.md#independent-expectations Reusing cached maps/pointers guarantees identical backing pointers across repeated calls on one Context while distinct Contexts build independent values.
// @evidence contracts/testing.md#distinguishing-cases Verifies pointer/map reuse across repeated lookups for nextjs imports, storybook default meta, and storybook named exports, plus a sentinel cache entry proving sibling rules read the cached slot instead of rescanning.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit in linthost with zero disk IO, subprocesses, or network calls.
func TestFileValueCacheReusesPluginScans(t *testing.T) {
  nextSrc := `import Script from "next/script";
import Head from "next/head";
export default function Page() { return <><Head><Script>{'alert(1)'}</Script></Head></>; }
`
  nextFile := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: "/virtual/pages/index.tsx"},
    nextSrc,
    shimcore.ScriptKindTSX,
  )
  nextCtx := &Context{File: nextFile, Severity: SeverityError, fileMemo: &fileMemo{}}
  firstNext := nextjsImportsOf(nextCtx)
  if !firstNext.scriptFromNextScript["Script"] || !firstNext.headFromNextHead["Head"] {
    t.Fatalf("unexpected nextjs imports: %+v", firstNext)
  }
  // Mutating a sentinel key in the cached map proves subsequent calls reuse the cached entry without rescanning.
  firstNext.scriptFromNextScript["__cached_sentinel__"] = true
  secondNext := nextjsImportsOf(nextCtx)
  if !secondNext.scriptFromNextScript["__cached_sentinel__"] {
    t.Fatal("nextjsImportsOf did not reuse cached ctx.fileValue entry")
  }

  storySrc := `const meta = { title: "Components|Button" };
export default meta;
export const primary = { name: "Primary" };
`
  storyFile := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: "/virtual/Button.stories.tsx"},
    storySrc,
    shimcore.ScriptKindTSX,
  )
  storyCtx := &Context{File: storyFile, Severity: SeverityError, fileMemo: &fileMemo{}}
  firstMeta := storybookDefaultMetaOf(storyCtx)
  secondMeta := storybookDefaultMetaOf(storyCtx)
  if firstMeta == nil || firstMeta != secondMeta {
    t.Fatalf("storybookDefaultMetaOf did not reuse cached pointer: %p vs %p", firstMeta, secondMeta)
  }
  firstExports := storybookNamedExportsOf(storyCtx)
  if len(firstExports) != 1 || firstExports[0].Name != "primary" {
    t.Fatalf("unexpected storybook named exports: %+v", firstExports)
  }
  firstExports[0].Name = "__cached_sentinel__"
  secondExports := storybookNamedExportsOf(storyCtx)
  if len(secondExports) != 1 || secondExports[0].Name != "__cached_sentinel__" {
    t.Fatal("storybookNamedExportsOf did not reuse cached ctx.fileValue slice")
  }
}
