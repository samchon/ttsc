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

//go:linkname bannerSanitizeJSDocLine github.com/samchon/ttsc/packages/banner/driver.sanitizeJSDocLine
func bannerSanitizeJSDocLine(line string) string
