// linkname_helpers_test.go exposes unexported symbols from the paths driver to
// this external test package via go:linkname. The struct layout mirrors
// driver.rewriter; the `paths*` names are test-local adapters so unit tests can
// reach driver internals without crossing module boundaries.
package paths_test

import (
  "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  _ "github.com/samchon/ttsc/packages/paths/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type pathsRewriter struct {
  checker           *shimchecker.Checker
  basePath          string
  canonicalFileName func(string) string
  jsxPreserve       bool
  outDir            string
  patterns          []pathsPathPattern
  rootDir           string
  sourceFiles       map[string]string
  resolvedSpecs     map[string]pathsResolvedSpec
  resolvedOutputs   map[string]string
  modules           unsafe.Pointer
}

type pathsResolvedSpec struct {
  source  string
  matched bool
  first   bool
}

type pathsPathPattern struct {
  pattern string
  targets []string
}

// registeredPlugins reads the registrations of this test process. The paths
// driver is the first, because this package imports it.
//
//go:linkname registeredPlugins github.com/samchon/ttsc/packages/ttsc/driver.registeredPlugins
func registeredPlugins() []any

//go:linkname pathsNewRewriter github.com/samchon/ttsc/packages/paths/driver.newRewriter
func pathsNewRewriter(prog *driver.Program) *pathsRewriter

//go:linkname pathsApply github.com/samchon/ttsc/packages/paths/driver.(*rewriter).apply
func pathsApply(r *pathsRewriter, file *shimast.SourceFile)

//go:linkname pathsVisitModuleSpecifiers github.com/samchon/ttsc/packages/paths/driver.visitModuleSpecifiers
func pathsVisitModuleSpecifiers(file *shimast.SourceFile, checker *shimchecker.Checker, visit func(*shimast.Node))

//go:linkname pathsModuleSpecifierCall github.com/samchon/ttsc/packages/paths/driver.moduleSpecifierCall
func pathsModuleSpecifierCall(call *shimast.CallExpression) (loader *shimast.Node, ok bool)

//go:linkname pathsRewriteFromDir github.com/samchon/ttsc/packages/paths/driver.(*rewriter).rewriteFromDir
func pathsRewriteFromDir(r *pathsRewriter, fromDir string, specifier string, importer *shimast.SourceFile, usage *shimast.Node) (string, bool)

// pathsRewrite rewrites specifier as the driver does for a file at fromSource,
// which it leaves alone when that file has no output.
func pathsRewrite(r *pathsRewriter, fromSource string, specifier string) (string, bool) {
  fromOut := pathsOutputPathForSource(r, fromSource)
  if fromOut == "" {
    return specifier, false
  }
  return pathsRewriteFromDir(r, shimtspath.GetDirectoryPath(fromOut), specifier, nil, nil)
}

//go:linkname pathsResolveSourceFrom github.com/samchon/ttsc/packages/paths/driver.(*rewriter).resolveSource
func pathsResolveSourceFrom(r *pathsRewriter, specifier string, importer *shimast.SourceFile, usage *shimast.Node) (string, bool)

// pathsResolveSource resolves specifier in a rewriter built without a Program.
func pathsResolveSource(r *pathsRewriter, specifier string) (string, bool) {
  return pathsResolveSourceFrom(r, specifier, nil, nil)
}

//go:linkname pathsLookupSource github.com/samchon/ttsc/packages/paths/driver.(*rewriter).lookupSource
func pathsLookupSource(r *pathsRewriter, candidate string) (string, bool)

//go:linkname pathsSourceKey github.com/samchon/ttsc/packages/paths/driver.(*rewriter).sourceKey
func pathsSourceKey(r *pathsRewriter, value string) string

//go:linkname pathsOutputPathForSource github.com/samchon/ttsc/packages/paths/driver.(*rewriter).outputPathForSource
func pathsOutputPathForSource(r *pathsRewriter, source string) string

//go:linkname pathsMatchPattern github.com/samchon/ttsc/packages/paths/driver.matchPattern
func pathsMatchPattern(pattern string, specifier string) (string, bool)

//go:linkname pathsOrderPatterns github.com/samchon/ttsc/packages/paths/driver.orderPatterns
func pathsOrderPatterns(patterns []pathsPathPattern)

//go:linkname pathsPatternPrefixLength github.com/samchon/ttsc/packages/paths/driver.patternPrefixLength
func pathsPatternPrefixLength(pattern string) int

//go:linkname pathsOptionalPath github.com/samchon/ttsc/packages/paths/driver.optionalPath
func pathsOptionalPath(value string, cwd string) string

//go:linkname pathsInferredRootDir github.com/samchon/ttsc/packages/paths/driver.inferredRootDir
func pathsInferredRootDir(configFilePath string, fileNames []string, currentDirectory string, caseSensitivity shimtspath.CaseSensitivity) string

//go:linkname pathsCommonSourceDir github.com/samchon/ttsc/packages/paths/driver.commonSourceDir
func pathsCommonSourceDir(fileNames []string, currentDirectory string, caseSensitivity shimtspath.CaseSensitivity) string

//go:linkname pathsNormalizePath github.com/samchon/ttsc/packages/paths/driver.normalizePath
func pathsNormalizePath(value string) string

//go:linkname pathsStripKnownSourceExtension github.com/samchon/ttsc/packages/paths/driver.stripKnownSourceExtension
func pathsStripKnownSourceExtension(value string) string

//go:linkname pathsReplaceSourceExtension github.com/samchon/ttsc/packages/paths/driver.replaceSourceExtension
func pathsReplaceSourceExtension(value string, ext string) string

//go:linkname pathsEmittedExtension github.com/samchon/ttsc/packages/paths/driver.emittedExtension
func pathsEmittedExtension(source string, jsxPreserve bool) string
