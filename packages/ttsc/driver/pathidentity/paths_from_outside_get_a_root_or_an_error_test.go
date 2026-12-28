package pathidentity

import (
  "runtime"
  "strings"
  "testing"
)

// TestPathsFromOutsideGetARootOrAnError verifies that a path without a root of
// the compiler is refused before a constructor of the compiler panics on it.
//
// Windows calls `1:\x` absolute, and the compiler finds no root in it. A native
// host that checked such an option or address by filepath.IsAbs alone ended in
// a panic instead of an answer (samchon/ttsc#3822, samchon/ttsc#3823).
//
//  1. Root an absolute path of the running system, and on Windows one of a drive
//     and one of a share.
//  2. Require an error with its text for a relative path, an empty one, an
//     address, and on Windows for a drive that is no letter and one left open.
//  3. Convert file addresses of the same places, and of localhost, a share and
//     an escaped percent sign. The drive that is no letter has a path here,
//     because an editor can hold such a document open.
//  4. Require an error for an address without a file.
//
// @evidence contracts/testing.md#behavioral-verification Both operations run on each spelling, and the rooted path, the native path or the refusal is compared.
// @evidence contracts/testing.md#independent-expectations Each expected path is written out for the system it belongs to.
// @evidence contracts/testing.md#distinguishing-cases A drive with a letter stands beside one with a digit, which Rooted refuses and an address names, a rooted path beside one without its drive, and a share beside localhost.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit that reads no file. The rows of Windows need its path grammar and run there.
func TestPathsFromOutsideGetARootOrAnError(t *testing.T) {
  windows := runtime.GOOS == "windows"
  accepted := map[string]string{"/work/../work/a.ts": "/work/a.ts", "/": "/"}
  refused := []string{"", ".", "work/a.ts", "../a.ts", "file:///work/a.ts"}
  if windows {
    accepted = map[string]string{`C:\work\..\work\a.ts`: "C:/work/a.ts", `c:\`: "c:/", `\\server\share\a.ts`: "//server/share/a.ts"}
    refused = append(refused, `1:\x`, "1:/x", `\work\a.ts`, "C:a.ts")
  }
  for path, want := range accepted {
    if got, err := Rooted(path); err != nil || string(got) != want {
      t.Errorf("%q has the root %q, want %q: %v", path, got, want, err)
    }
  }
  for _, path := range refused {
    if got, err := Rooted(path); err == nil || got != "" {
      t.Errorf("%q has the root %q, want an error", path, got)
    }
  }

  addresses := map[string]string{
    "file:///work/a%20b.ts":       "/work/a b.ts",
    "file:///work/a%2520b.ts":     "/work/a%20b.ts",
    "file://localhost/work/a.ts":  "/work/a.ts",
    "file://LOCALHOST/work/a.ts":  "/work/a.ts",
    "file://server/share/a.ts":    "/server/share/a.ts",
    "file:///c:/work/a.ts":        "/c:/work/a.ts",
    "file:///work/dir/../a.ts#L1": "/work/a.ts",
    "file:///work/%C3%A9.ts":      "/work/é.ts",
  }
  nameless := []string{"", "file://", "file://server", "file:a.ts", "https://example.com/a.ts", "untitled:Untitled-1", "file:///%zz"}
  if windows {
    addresses = map[string]string{
      "file:///c:/work/a%20b.ts":     `c:\work\a b.ts`,
      "file:///c%3A/work/a%2520b.ts": `c:\work\a%20b.ts`,
      "file://localhost/c:/a.ts":     `c:\a.ts`,
      "file://LOCALHOST/c:/a.ts":     `c:\a.ts`,
      "file://server/share/a.ts":     `\\server\share\a.ts`,
      "file:///c:":                   `c:\`,
      "file:///1:/x.ts":              `1:\x.ts`,
    }
  }
  for uri, want := range addresses {
    if got, err := FromURI(uri); err != nil || got != want {
      t.Errorf("%s names %q, want %q: %v", uri, got, want, err)
    }
  }
  for _, uri := range nameless {
    got, err := FromURI(uri)
    if err == nil || got != "" {
      t.Errorf("%q names %q, want no file", uri, got)
    } else if uri != "" && !strings.Contains(err.Error(), uri) {
      t.Errorf("the refusal of %q does not name it: %v", uri, err)
    }
  }
}
