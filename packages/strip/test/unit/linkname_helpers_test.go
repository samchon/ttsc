// linkname_helpers_test.go exposes unexported symbols from the strip driver to
// this external test package via go:linkname. Each declaration mirrors a
// private type or function exactly so config and pattern unit tests can reach
// driver internals without crossing module boundaries.
package strip_test

import (
  _ "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  _ "github.com/samchon/ttsc/packages/strip/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/configloader"
)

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
func stripLoadStripConfigMapReporting(pluginConfig map[string]any, cwd, tsconfigPath string, reporter configloader.Reporter) (map[string]any, error)

// stripLoadStripConfigMapWithReporters loads the config and hands every report
// to the function of its kind.
func stripLoadStripConfigMapWithReporters(pluginConfig map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter, realpathReporter func(string, *string), incompleteReporters ...func()) (map[string]any, error) {
  return stripLoadStripConfigMapReporting(pluginConfig, cwd, tsconfigPath, hostInputReports{
    input:      reporter,
    hash:       hashReporter,
    realpath:   realpathReporter,
    incomplete: incompleteReporters,
  })
}

// stripLoadStripConfigMap loads the config without observing its inputs.
func stripLoadStripConfigMap(pluginConfig map[string]any, cwd, tsconfigPath string) (map[string]any, error) {
  return stripLoadStripConfigMapWithReporters(pluginConfig, cwd, tsconfigPath, nil, nil, nil)
}

type stripRewriter struct {
  calls         []stripCallPattern
  stripDebugger bool
  check         func()
  maxParts      int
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
  return stripShouldStripStatement(stripCallStatement(name), s)
}

//go:linkname stripParseCallPattern github.com/samchon/ttsc/packages/strip/driver.parseCallPattern
func stripParseCallPattern(text string) (stripCallPattern, error)

//go:linkname stripShouldStripStatement github.com/samchon/ttsc/packages/strip/driver.shouldStripStatement
func stripShouldStripStatement(node *shimast.Node, strip *stripRewriter) bool

//go:linkname stripFilterChildStatements github.com/samchon/ttsc/packages/strip/driver.filterChildStatements
func stripFilterChildStatements(node *shimast.Node, strip *stripRewriter)

//go:linkname stripFilterStatements github.com/samchon/ttsc/packages/strip/driver.filterStatements
func stripFilterStatements(list *shimast.NodeList, strip *stripRewriter)

// registeredPlugins reads the registrations of this test process. The strip
// driver is the first, because this package imports it.
//
//go:linkname registeredPlugins github.com/samchon/ttsc/packages/ttsc/driver.registeredPlugins
func registeredPlugins() []any

//go:linkname stripStringArrayConfig github.com/samchon/ttsc/packages/strip/driver.stringArrayConfig
func stripStringArrayConfig(config map[string]any, key string) ([]string, error)

//go:linkname stripEqualStringSlices github.com/samchon/ttsc/packages/strip/driver.equalStringSlices
func stripEqualStringSlices(left, right []string) bool
