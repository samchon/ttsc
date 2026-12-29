// linkname_helpers_test.go exposes unexported symbols from the paths driver to
// this external test package via go:linkname. The struct layout mirrors
// driver.rewriter; the `paths*` names are test-local adapters so unit tests can
// reach driver internals without crossing module boundaries.
package paths_test

import (
  _ "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  _ "github.com/samchon/ttsc/packages/paths/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type pathsRewriter struct {
  checker         *shimchecker.Checker
  program         *shimcompiler.Program
  aliases         *shimcompiler.PathMappings
  basePath        string
  caseSensitivity shimtspath.CaseSensitivity
  sourceFiles     map[string]*shimast.SourceFile
  resolvedSpecs   map[string]pathsResolvedSpec
  resolvedOutputs map[*shimast.SourceFile]string
  modules         *pathsProgramModules
}

type pathsProgramModules struct {
  program  *shimcompiler.Program
  required map[pathsModuleRequest]pathsResolvedModule
}

type pathsModuleRequest struct {
  folder    string
  specifier string
}

type pathsResolvedModule struct {
  file     shimtspath.RootedFilePath
  resolved bool
}

type pathsProjection struct {
  specifiers []pathsModuleSpecifier
  rewrites   []string
  tree       *shimast.SourceFile
}

type pathsModuleSpecifier struct {
  literal *shimast.Node
  loader  *shimast.Node
}

type pathsResolvedSpec struct {
  source  *shimast.SourceFile
  matched bool
  first   bool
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

//go:linkname pathsProject github.com/samchon/ttsc/packages/paths/driver.(*rewriter).project
func pathsProject(r *pathsRewriter, file *shimast.SourceFile, held pathsProjection) pathsProjection

//go:linkname pathsModuleSpecifiers github.com/samchon/ttsc/packages/paths/driver.moduleSpecifiers
func pathsModuleSpecifiers(file *shimast.SourceFile) []pathsModuleSpecifier

//go:linkname pathsWalkModuleSpecifiers github.com/samchon/ttsc/packages/paths/driver.walkModuleSpecifiers
func pathsWalkModuleSpecifiers(file *shimast.SourceFile, report func(literal, loader *shimast.Node))

//go:linkname pathsModuleSpecifierCall github.com/samchon/ttsc/packages/paths/driver.moduleSpecifierCall
func pathsModuleSpecifierCall(call *shimast.CallExpression) (loader *shimast.Node, ok bool)

//go:linkname pathsNormalizePath github.com/samchon/ttsc/packages/paths/driver.normalizePath
func pathsNormalizePath(value string) string

//go:linkname pathsResolveSpec github.com/samchon/ttsc/packages/paths/driver.(*rewriter).resolveSpec
func pathsResolveSpec(r *pathsRewriter, specifier string) pathsResolvedSpec

//go:linkname pathsLookupSource github.com/samchon/ttsc/packages/paths/driver.(*rewriter).lookupSource
func pathsLookupSource(r *pathsRewriter, candidate string) (source *shimast.SourceFile, sure bool)

//go:linkname pathsSourceKey github.com/samchon/ttsc/packages/paths/driver.(*rewriter).sourceKey
func pathsSourceKey(r *pathsRewriter, value string) string

//go:linkname pathsOutputPathForSource github.com/samchon/ttsc/packages/paths/driver.(*rewriter).outputPathForSource
func pathsOutputPathForSource(r *pathsRewriter, source *shimast.SourceFile) string
