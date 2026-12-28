package linthost

import (
  "runtime"
  "testing"
)

// TestFileURLMatchesNodeShape verifies the file URL strings generated for the
// ephemeral TypeScript config loader. Node consumes these with dynamic import,
// so the Go side must match Node's pathToFileURL shape for Windows drive and
// UNC paths, including characters that require URL escaping.
//
//  1. Convert every split Windows spelling on each platform.
//  2. Convert whole paths of the platform that runs the test.
//  3. Compare each URL with the authored one.
//
// @evidence contracts/testing.md#behavioral-verification fileURL converts an authored absolute path into an exact escaped file URI; every platform converts split drive, UNC, extended-drive and extended-UNC spellings, and Windows also splits them itself.
// @evidence contracts/testing.md#independent-expectations Literal file-URI expectations preserve path separators and encode spaces, hash and percent as URI path data; the independently authored strings do not reuse fileURL to compute its output.
// @evidence contracts/testing.md#distinguishing-cases The slash-form escaped path and every split Windows spelling run on each platform, the incomplete UNC names and both volumes Go reports for an extended one among them. Only Windows exercises native filepath.VolumeName and filepath.ToSlash.
// @evidence contracts/testing.md#execution-ownership TestFileURLMatchesNodeShape owns its named table as one selected Go unit entry invoking fileURL and the current platform's filepath primitives directly without consumers or child hosts. Windows volume parsing belongs to the native Windows unit population; tag presence does not certify execution of those conditional rows.
func TestFileURLMatchesNodeShape(t *testing.T) {
  type testCase struct {
    name     string
    location string
    want     string
  }

  cases := []testCase{
    {
      name:     "posix escapes path characters",
      location: "/tmp/a b/#lint%.config.ts",
      want:     "file:///tmp/a%20b/%23lint%25.config.ts",
    },
  }

  if runtime.GOOS == "windows" {
    cases = append(cases,
      testCase{
        name:     "windows drive path",
        location: `C:\a b\#lint%.config.ts`,
        want:     "file:///C:/a%20b/%23lint%25.config.ts",
      },
      testCase{
        name:     "windows unc path",
        location: `\\server\share\a b\lint.config.ts`,
        want:     "file://server/share/a%20b/lint.config.ts",
      },
      testCase{
        name:     "windows extended drive path",
        location: `\\?\C:\a b\lint.config.ts`,
        want:     "file:///C:/a%20b/lint.config.ts",
      },
      testCase{
        name:     "windows extended unc path",
        location: `\\?\UNC\server\share\a b\lint.config.ts`,
        want:     "file://server/share/a%20b/lint.config.ts",
      },
    )
  }

  // The volume and the path a Windows host splits, with forward slashes.
  for _, split := range []struct{ volume, pathname, want string }{
    {"C:", "C:/a b/#lint%.config.ts", "file:///C:/a%20b/%23lint%25.config.ts"},
    {"//server/share", "//server/share/a b/lint.config.ts", "file://server/share/a%20b/lint.config.ts"},
    {"//server/share", "//server/share", "file://server/share"},
    {"//?/C:", "//?/C:/a b/lint.config.ts", "file:///C:/a%20b/lint.config.ts"},
    {"//?/C:", "//?/C:", "file:///C:"},
    // Go 1.26 names the volume of an extended UNC path by its prefix alone.
    {"//?/UNC", "//?/UNC/server/share/lint.config.ts", "file://server/share/lint.config.ts"},
    {"//?/UNC/server/share", "//?/UNC/server/share/lint.config.ts", "file://server/share/lint.config.ts"},
    {"//?/UNC", "//?/UNC/server", "file:///server"},
    {"//?/UNC", "//?/UNC/server/", "file:///server/"},
  } {
    if got := fileURLOn(split.volume, split.pathname); got != split.want {
      t.Errorf("%s on %s has the URL %q, want %q", split.pathname, split.volume, got, split.want)
    }
  }

  for _, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      if got := fileURL(c.location); got != c.want {
        t.Fatalf("fileURL(%q) = %q, want %q", c.location, got, c.want)
      }
    })
  }
}
