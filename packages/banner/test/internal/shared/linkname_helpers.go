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

//go:linkname BannerResolveBannerTextWithReporters github.com/samchon/ttsc/packages/banner/driver.resolveBannerTextWithReporters
func BannerResolveBannerTextWithReporters(edge ConfigLoaderEdge, config map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter func(string, *string), realpathReporter func(string, *string), incompleteReporters ...func()) (string, error)

//go:linkname bannerParseBannerWithReporters github.com/samchon/ttsc/packages/banner/driver.parseBannerWithReporters
func bannerParseBannerWithReporters(config map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter func(string, *string), realpathReporter func(string, *string), incompleteReporters ...func()) (string, error)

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
  return bannerParseBannerWithReporters(config, cwd, tsconfigPath, nil, nil, nil)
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
