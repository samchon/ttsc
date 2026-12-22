package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies a Swagger source is read as the kind of location it is.
 *
 * Every value passes a URL parser first. A file name with a percent sign is no
 * URL, and it was once refused although the file was there.
 *
 * 1. Normalize local names, shares, drives and URLs.
 * 2. Require the one spelling each location keeps.
 * 3. Refuse every value that names no document, each for its own reason.
 *
 * @evidence contracts/testing.md#behavioral-verification normalizeSwaggerSource returns either a source or a problem for every row, never both.
 * @evidence contracts/testing.md#independent-expectations The kept spellings follow from path cleaning with forward slashes, and a URL keeps its bytes. Each refusal names what is missing from the location.
 * @evidence contracts/testing.md#distinguishing-cases A percent sign that is no URL escape stands in a relative name, below a drive and in a URL, where only the last is refused. Directories, drives with and without a separator, schemes, hosts and fragments each have both sides here or in the redaction case.
 * @evidence contracts/testing.md#execution-ownership TestSwaggerSourcesKeepLocalNamesNoURLCanHold is a Go unit entry over literal strings.
 */
func TestSwaggerSourcesKeepLocalNamesNoURLCanHold(t *testing.T) {
  for value, want := range map[string]string{
    "docs/50%.json":                 "docs/50%.json",
    "docs\\%zz.json":                "docs/%zz.json",
    "C:/api/%zz.json":               "C:/api/%zz.json",
    "docs/a%20b.json":               "docs/a%20b.json",
    "./docs/../api/a.json":          "api/a.json",
    "../../a.json":                  "../../a.json",
    "C:\\api\\.\\a.json":            "C:/api/a.json",
    "//server/share/../b/a.json":    "//server/b/a.json",
    "HTTPS://example.com/a?b=%20c":  "HTTPS://example.com/a?b=%20c",
    "http://example.com/../a.json/": "http://example.com/../a.json/",
  } {
    if source, problem := normalizeSwaggerSource(value); source != want || problem != "" {
      t.Errorf("%q = %q, %q, want %q", value, source, problem, want)
    }
  }
  for value, want := range map[string]string{
    "":                          "must not be empty",
    " a.json":                   "leading or trailing whitespace",
    "a.json\t":                  "leading or trailing whitespace",
    "C:a.json":                  "is drive-relative",
    "C:":                        "is drive-relative",
    "https://example.com/%zz":   "the URL could not be parsed",
    "http:%zz":                  "has no host",
    "ftp://example.com/a.json":  "unsupported URL scheme 'ftp'",
    "https:///a.json":           "has no host",
    "https://example.com/a#b":   "must not contain a fragment",
    "docs/x://example.com/a":    "invalid Swagger source URL",
    ".":                         "names a directory",
    "docs/..":                   "names a directory",
    "../..":                     "names a directory",
    "/.":                        "names a directory",
    "C:/.":                      "names a directory",
    "docs/":                     "names a directory",
  } {
    if source, problem := normalizeSwaggerSource(value); source != "" || !strings.Contains(problem, want) {
      t.Errorf("%q = %q, %q, want a problem with %q", value, source, problem, want)
    }
  }
}
