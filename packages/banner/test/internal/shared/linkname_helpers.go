// linkname_helpers.go exposes unexported symbols from the banner driver to
// the unit test package via go:linkname. Each declaration mirrors the
// private function or variable exactly so driver unit tests can reach package
// internals without violating module boundaries.
package shared

import (
  _ "unsafe"

  _ "github.com/samchon/ttsc/packages/banner/driver"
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

//go:linkname bannerResolveBannerText github.com/samchon/ttsc/packages/banner/driver.resolveBannerText
func bannerResolveBannerText(config map[string]any, cwd, tsconfigPath string, reporter configloader.Reporter) (string, error)

//go:linkname bannerParseBanner github.com/samchon/ttsc/packages/banner/driver.parseBanner
func bannerParseBanner(config map[string]any, cwd, tsconfigPath string, reporter configloader.Reporter) (string, error)

// BannerResolveBannerTextWithReporters resolves banner text and hands every
// report to the function of its kind.
func BannerResolveBannerTextWithReporters(config map[string]any, cwd, tsconfigPath string, reporter func(string), hashReporter func(string, *string), realpathReporter func(string, *string), incompleteReporters ...func()) (string, error) {
  return bannerResolveBannerText(config, cwd, tsconfigPath, hostInputReports{
    input:      reporter,
    hash:       hashReporter,
    realpath:   realpathReporter,
    incomplete: incompleteReporters,
  })
}

// BannerResolveBannerText resolves banner text without observation reporters.
func BannerResolveBannerText(config map[string]any, cwd, tsconfigPath string) (string, error) {
  return BannerResolveBannerTextWithReporters(config, cwd, tsconfigPath, nil, nil, nil)
}

// BannerParseBanner formats banner text without observation reporters.
func BannerParseBanner(config map[string]any, cwd, tsconfigPath string) (string, error) {
  return bannerParseBanner(config, cwd, tsconfigPath, hostInputReports{})
}
