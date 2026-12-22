// linkname_helpers_test.go exposes unexported symbols from the strip driver to
// this external test package via go:linkname. Each declaration mirrors a
// private type or function exactly so config and pattern unit tests can reach
// driver internals without crossing module boundaries.
package strip_test

import (
  "context"
  "os"
  "os/exec"
  "strings"
  "sync"
  _ "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  _ "github.com/samchon/ttsc/packages/strip/driver"
)

// configLoaderEdge mirrors the driver's own type field for field: everything a
// config load does outside the memory of its process.
type configLoaderEdge struct {
  createDirectory func(location string) (string, error)
  evaluations     *configEvaluations
  linkModules     func(tempDir, sourceDir string) error
  run             func(command *exec.Cmd) ([]byte, error)
  writeFile       func(name string, data []byte, mode os.FileMode) error
}

// configEvaluations mirrors the driver's own type field for field. A case only
// allocates one, and the driver fills it.
type configEvaluations struct {
  mu      sync.Mutex
  entries map[struct{ location, resolutionRoot, cwd string }]stripLoadedConfig
}

//go:linkname stripNativeConfigLoaderEdge github.com/samchon/ttsc/packages/strip/driver.nativeConfigLoaderEdge
func stripNativeConfigLoaderEdge() configLoaderEdge

// hostInputReporter mirrors the driver's unexported interface method for method.
type hostInputReporter interface {
  ReportHostInput(file string)
  ReportHostInputHash(file string, hash *string)
  ReportHostInputRealpath(file string, realpath *string)
  ReportObservationIncomplete()
}

// hostInputReports is the reporter a case observes. A nil function is a report
// the case does not look at.
type hostInputReports struct {
  input      func(string)
  hash       func(string, *string)
  realpath   func(string, *string)
  incomplete []func()
}

func (r hostInputReports) ReportHostInput(file string) {
  if r.input != nil {
    r.input(file)
  }
}

func (r hostInputReports) ReportHostInputHash(file string, hash *string) {
  if r.hash != nil {
    r.hash(file, hash)
  }
}

func (r hostInputReports) ReportHostInputRealpath(file string, realpath *string) {
  if r.realpath != nil {
    r.realpath(file, realpath)
  }
}

func (r hostInputReports) ReportObservationIncomplete() {
  for _, report := range r.incomplete {
    report()
  }
}

//go:linkname stripLoadStripConfigMapReporting github.com/samchon/ttsc/packages/strip/driver.loadStripConfigMap
func stripLoadStripConfigMapReporting(edge configLoaderEdge, pluginConfig map[string]any, cwd, tsconfigPath string, reporter hostInputReporter) (map[string]any, error)

// stripLoadStripConfigMapWithReporters loads the config and hands every report
// to the function of its kind.
func stripLoadStripConfigMapWithReporters(edge configLoaderEdge, pluginConfig map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter, realpathReporter func(string, *string), incompleteReporters ...func()) (map[string]any, error) {
  return stripLoadStripConfigMapReporting(edge, pluginConfig, cwd, tsconfigPath, hostInputReports{
    input:      reporter,
    hash:       hashReporter,
    realpath:   realpathReporter,
    incomplete: incompleteReporters,
  })
}

//go:linkname stripFindNearestNodeModules github.com/samchon/ttsc/packages/strip/driver.stripFindNearestNodeModules
func stripFindNearestNodeModules(start string) string

// stripLoadStripConfigMap loads the config without observing its inputs. Its edge
// is empty, so a config that needs a process or a loader directory fails here.
func stripLoadStripConfigMap(pluginConfig map[string]any, cwd, tsconfigPath string) (map[string]any, error) {
  return stripLoadStripConfigMapWithReporters(configLoaderEdge{}, pluginConfig, cwd, tsconfigPath, nil, nil, nil)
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

//go:linkname stripPlatformCompilerFrom github.com/samchon/ttsc/packages/strip/driver.stripPlatformCompilerFrom
func stripPlatformCompilerFrom(packageDir, platform, arch string) string

//go:linkname stripLinkNodeModules github.com/samchon/ttsc/packages/strip/driver.stripLinkNodeModules
func stripLinkNodeModules(goos, nodeModules, link string, symlink, junction func(string, string) error) error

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
func stripLoadStripConfigFileWithInputs(edge configLoaderEdge, location, resolutionRoot string) (stripLoadedConfig, error)

//go:linkname stripRelativeImportSpecifier github.com/samchon/ttsc/packages/strip/driver.stripRelativeImportSpecifier
func stripRelativeImportSpecifier(fromDir, location string) (string, error)
