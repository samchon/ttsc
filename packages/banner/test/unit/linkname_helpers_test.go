// linkname_helpers_test.go exposes unexported symbols from the banner driver to
// this external test package via go:linkname. Each declaration mirrors the
// private function or variable exactly so driver unit tests can reach package
// internals without violating module boundaries.
package banner_test

import (
  _ "unsafe"

  _ "github.com/samchon/ttsc/packages/banner/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

//go:linkname bannerValidateBannerConfig github.com/samchon/ttsc/packages/banner/driver.validateBannerConfig
func bannerValidateBannerConfig(config map[string]any) error

//go:linkname bannerTextFromConfigValue github.com/samchon/ttsc/packages/banner/driver.bannerTextFromConfigValue
func bannerTextFromConfigValue(raw any, label string) (string, bool, error)

//go:linkname bannerFindBannerConfigFile github.com/samchon/ttsc/packages/banner/driver.findBannerConfigFile
func bannerFindBannerConfigFile(cwd, tsconfigPath string) (string, []driver.ConfigCandidate, error)

//go:linkname bannerResolveBannerConfigPath github.com/samchon/ttsc/packages/banner/driver.resolveBannerConfigPath
func bannerResolveBannerConfigPath(configPath, cwd, tsconfigPath string) string

//go:linkname bannerTsconfigBaseDir github.com/samchon/ttsc/packages/banner/driver.tsconfigBaseDir
func bannerTsconfigBaseDir(cwd, tsconfigPath string) string

//go:linkname bannerIsBannerConfigFileName github.com/samchon/ttsc/packages/banner/driver.isBannerConfigFileName
func bannerIsBannerConfigFileName(name string) bool

//go:linkname bannerResolveTtsxLauncher github.com/samchon/ttsc/packages/banner/driver.resolveTtsxLauncher
func bannerResolveTtsxLauncher(anchors []string) string

//go:linkname bannerNodePackageManifestFrom github.com/samchon/ttsc/packages/banner/driver.nodePackageManifestFrom
func bannerNodePackageManifestFrom(anchor, pkg string) string

//go:linkname bannerNodePlatformPairFor github.com/samchon/ttsc/packages/banner/driver.nodePlatformPairFor
func bannerNodePlatformPairFor(goos, goarch string) (string, string)

//go:linkname bannerPlatformCompilerFrom github.com/samchon/ttsc/packages/banner/driver.platformCompilerFrom
func bannerPlatformCompilerFrom(packageDir, platform, arch string) string

//go:linkname bannerLinkNodeModules github.com/samchon/ttsc/packages/banner/driver.linkNodeModules
func bannerLinkNodeModules(goos, nodeModules, link string, symlink, junction func(string, string) error) error

//go:linkname bannerNodeConfigLoaderEnv github.com/samchon/ttsc/packages/banner/driver.nodeConfigLoaderEnv
func bannerNodeConfigLoaderEnv(location string) []string

//go:linkname bannerLinkNearestNodeModules github.com/samchon/ttsc/packages/banner/driver.linkNearestNodeModules
func bannerLinkNearestNodeModules(tempDir, sourceDir string) error

//go:linkname bannerSetEnv github.com/samchon/ttsc/packages/banner/driver.setEnv
func bannerSetEnv(env []string, key, value string) []string

//go:linkname bannerSanitizeJSDocLine github.com/samchon/ttsc/packages/banner/driver.sanitizeJSDocLine
func bannerSanitizeJSDocLine(line string) string

//go:linkname bannerRelativeImportSpecifier github.com/samchon/ttsc/packages/banner/driver.relativeImportSpecifier
func bannerRelativeImportSpecifier(fromDir, location string) (string, error)

//go:linkname bannerShouldRunTtsxThroughNode github.com/samchon/ttsc/packages/banner/driver.shouldRunTtsxThroughNode
func bannerShouldRunTtsxThroughNode(binary string) bool

//go:linkname bannerPhysicalHostInput github.com/samchon/ttsc/packages/banner/driver.physicalHostInput
func bannerPhysicalHostInput(location string) *string
