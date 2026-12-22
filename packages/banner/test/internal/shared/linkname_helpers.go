// linkname_helpers.go exposes unexported symbols from the banner driver to
// the unit test package via go:linkname. Each declaration mirrors the
// private function or variable exactly so driver unit tests can reach package
// internals without violating module boundaries.
package shared

import (
  "context"
  "os"
  "os/exec"
  _ "unsafe"

  _ "github.com/samchon/ttsc/packages/banner/driver"
)

// bannerLoadedConfig mirrors the driver's unexported result of one config load
// field for field; the linknamed functions below return it by value.
type bannerLoadedConfig struct {
  complete  bool
  hashes    map[string]*string
  inputs    []string
  realpaths map[string]*string
  value     any
}

// ConfigLoaderEdge mirrors the driver's unexported configLoaderEdge field for
// field: everything a config load does outside the memory of its process.
type ConfigLoaderEdge struct {
  CreateDirectory func(location string) (string, error)
  LinkModules     func(tempDir, sourceDir string) error
  Run             func(command *exec.Cmd) ([]byte, error)
  WriteFile       func(name string, data []byte, mode os.FileMode) error
}

//go:linkname BannerNativeConfigLoaderEdge github.com/samchon/ttsc/packages/banner/driver.nativeConfigLoaderEdge
func BannerNativeConfigLoaderEdge() ConfigLoaderEdge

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

//go:linkname bannerResolveBannerText github.com/samchon/ttsc/packages/banner/driver.resolveBannerText
func bannerResolveBannerText(edge ConfigLoaderEdge, config map[string]any, cwd, tsconfigPath string, reporter hostInputReporter) (string, error)

//go:linkname bannerParseBanner github.com/samchon/ttsc/packages/banner/driver.parseBanner
func bannerParseBanner(config map[string]any, cwd, tsconfigPath string, reporter hostInputReporter) (string, error)

// BannerResolveBannerTextWithReporters resolves banner text and hands every
// report to the function of its kind.
func BannerResolveBannerTextWithReporters(edge ConfigLoaderEdge, config map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter func(string, *string), realpathReporter func(string, *string), incompleteReporters ...func()) (string, error) {
  return bannerResolveBannerText(edge, config, cwd, tsconfigPath, hostInputReports{
    input:      reporter,
    hash:       hashReporter,
    realpath:   realpathReporter,
    incomplete: incompleteReporters,
  })
}

//go:linkname BannerLoadConfigFileWithInputs github.com/samchon/ttsc/packages/banner/driver.loadBannerConfigFileWithInputs
func BannerLoadConfigFileWithInputs(edge ConfigLoaderEdge, location, resolutionRoot string) (bannerLoadedConfig, error)

//go:linkname bannerTtsxCommandContext github.com/samchon/ttsc/packages/banner/driver.ttsxCommandContext
func bannerTtsxCommandContext(ctx context.Context, anchors []string, args ...string) *exec.Cmd

// BannerResolveBannerText resolves banner text without observation reporters. Its edge is
// empty, so a config that needs a process or a loader directory fails here.
func BannerResolveBannerText(config map[string]any, cwd, tsconfigPath string) (string, error) {
  return BannerResolveBannerTextWithReporters(ConfigLoaderEdge{}, config, cwd, tsconfigPath, nil, nil, nil)
}

// BannerParseBanner formats banner text without observation reporters.
func BannerParseBanner(config map[string]any, cwd, tsconfigPath string) (string, error) {
  return bannerParseBanner(config, cwd, tsconfigPath, hostInputReports{})
}

//go:linkname BannerTypeScriptConfigLoaderTsconfig github.com/samchon/ttsc/packages/banner/driver.typeScriptConfigLoaderTsconfig
func BannerTypeScriptConfigLoaderTsconfig(loader, location, outDir string) string

// BannerTtsxCommand builds the ttsx command without a deadline context.
func BannerTtsxCommand(anchors []string, args ...string) *exec.Cmd {
  return bannerTtsxCommandContext(context.Background(), anchors, args...)
}

//go:linkname BannerConfigToolAnchors github.com/samchon/ttsc/packages/banner/driver.configToolAnchors
func BannerConfigToolAnchors(configPath, resolutionRoot string) []string

//go:linkname BannerResolveConfigTsgo github.com/samchon/ttsc/packages/banner/driver.resolveConfigTsgo
func BannerResolveConfigTsgo(anchors []string) string

//go:linkname BannerNodePlatformPair github.com/samchon/ttsc/packages/banner/driver.nodePlatformPair
func BannerNodePlatformPair() (string, string)

//go:linkname BannerRealpathIfPossible github.com/samchon/ttsc/packages/banner/driver.realpathIfPossible
func BannerRealpathIfPossible(location string) string

//go:linkname BannerFindNearestNodeModules github.com/samchon/ttsc/packages/banner/driver.findNearestNodeModules
func BannerFindNearestNodeModules(start string) string
