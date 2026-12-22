// linkname_helpers_test.go exposes unexported symbols from the strip driver to
// this external test package via go:linkname. Each declaration mirrors a
// private type or function exactly so config and pattern unit tests can reach
// driver internals without crossing module boundaries.
package strip_test

import (
  "context"
  "os/exec"
  "strings"
  _ "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  _ "github.com/samchon/ttsc/packages/strip/driver"
)

//go:linkname stripLoadStripConfigMapWithReporters github.com/samchon/ttsc/packages/strip/driver.loadStripConfigMapWithReporters
func stripLoadStripConfigMapWithReporters(pluginConfig map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter, realpathReporter func(string, *string), incompleteReporters ...func()) (map[string]any, error)

// stripLoadStripConfigMap loads the config without observing its inputs.
func stripLoadStripConfigMap(pluginConfig map[string]any, cwd, tsconfigPath string) (map[string]any, error) {
  return stripLoadStripConfigMapWithReporters(pluginConfig, cwd, tsconfigPath, nil, nil, nil)
}

type stripRewriter struct {
  calls         []stripCallPattern
  stripDebugger bool
}

type stripCallPattern struct {
  parts    []string
  wildcard bool
}

//go:linkname stripParseStrip github.com/samchon/ttsc/packages/strip/driver.parseStrip
func stripParseStrip(config map[string]any) (*stripRewriter, error)

//go:linkname stripApply github.com/samchon/ttsc/packages/strip/driver.(*stripRewriter).apply
func stripApply(s *stripRewriter, file *shimast.SourceFile)

// stripMatchesCall reports whether the driver removes the statement `name()`.
func stripMatchesCall(s *stripRewriter, name string) bool {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  parts := strings.Split(name, ".")
  callee := factory.NewIdentifier(parts[0])
  for _, part := range parts[1:] {
    callee = factory.NewPropertyAccessExpression(callee, nil, factory.NewIdentifier(part), shimast.NodeFlagsNone)
  }
  call := factory.NewCallExpression(callee, nil, nil, factory.NewNodeList(nil), shimast.NodeFlagsNone)
  return stripShouldStripStatement(factory.NewExpressionStatement(call), s)
}

//go:linkname stripParseCallPattern github.com/samchon/ttsc/packages/strip/driver.parseCallPattern
func stripParseCallPattern(text string) (stripCallPattern, error)

//go:linkname stripShouldStripStatement github.com/samchon/ttsc/packages/strip/driver.shouldStripStatement
func stripShouldStripStatement(node *shimast.Node, strip *stripRewriter) bool

//go:linkname stripFilterChildStatements github.com/samchon/ttsc/packages/strip/driver.filterChildStatements
func stripFilterChildStatements(node *shimast.Node, strip *stripRewriter)

// registeredPlugin reads one registration of this test process. The strip
// driver is the first, because this package imports it.
//
//go:linkname registeredPlugin github.com/samchon/ttsc/packages/ttsc/driver.registeredPlugin
func registeredPlugin(index int) (any, bool)

//go:linkname stripStringArrayConfig github.com/samchon/ttsc/packages/strip/driver.stringArrayConfig
func stripStringArrayConfig(config map[string]any, key string) ([]string, error)

//go:linkname stripEqualStringSlices github.com/samchon/ttsc/packages/strip/driver.equalStringSlices
func stripEqualStringSlices(left, right []string) bool

//go:linkname stripTypeScriptLoaderTsconfig github.com/samchon/ttsc/packages/strip/driver.stripTypeScriptLoaderTsconfig
func stripTypeScriptLoaderTsconfig(loader, location, outDir string) string

//go:linkname stripResolveTtsxLauncher github.com/samchon/ttsc/packages/strip/driver.stripResolveTtsxLauncher
func stripResolveTtsxLauncher(anchors []string) string

//go:linkname stripNodePackageManifestFrom github.com/samchon/ttsc/packages/strip/driver.stripNodePackageManifestFrom
func stripNodePackageManifestFrom(anchor, pkg string) string

//go:linkname stripNodePlatformPairFor github.com/samchon/ttsc/packages/strip/driver.stripNodePlatformPairFor
func stripNodePlatformPairFor(goos, goarch string) (string, string)

//go:linkname stripTtsxCommandContext github.com/samchon/ttsc/packages/strip/driver.stripTtsxCommandContext
func stripTtsxCommandContext(ctx context.Context, anchors []string, args ...string) *exec.Cmd

//go:linkname stripPhysicalHostInput github.com/samchon/ttsc/packages/strip/driver.stripPhysicalHostInput
func stripPhysicalHostInput(location string) *string

type stripLoadedConfig struct {
  complete  bool
  hashes    map[string]*string
  inputs    []string
  realpaths map[string]*string
  value     any
}

//go:linkname stripLoadStripConfigFileWithInputs github.com/samchon/ttsc/packages/strip/driver.loadStripConfigFileWithInputs
func stripLoadStripConfigFileWithInputs(location, resolutionRoot string) (stripLoadedConfig, error)

// stripLoadStripConfigFile returns the evaluated config value alone.
func stripLoadStripConfigFile(location, resolutionRoot string) (any, error) {
  loaded, err := stripLoadStripConfigFileWithInputs(location, resolutionRoot)
  return loaded.value, err
}
