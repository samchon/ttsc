package lspserver

import (
  "net/url"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestProjectInputsMatchMissingExactAndGlob verifies URI matching consumes the
// declaration snapshot rather than the set of files that happened to exist.
//
// Supplied URI spellings for absent exact and globbed paths exercise direct
// matching before those files exist. Actual create/change/delete delivery is
// not executed. Unrelated files and remote URIs must not match.
//
//  1. Normalize one missing exact path, two zero-match globs and executable
//     reload paths, then assign that owned snapshot directly to a source.
//  2. Match URI spellings for future files without creating them.
//  3. Match only exact files, directory identity, or immediate topology
//     entries as executable-selection input scope.
//  4. Reject an unrelated Markdown file and an HTTPS resource.
//
// A table of plain segments first gives every wildcard rule one matching and one
// other path.
//
// @evidence contracts/testing.md#behavioral-verification URI matching consumes the declaration snapshot: future files match a missing exact path and zero-match globs, reload scope matches only exact files, directory identity and immediate entries, and unrelated Markdown or an HTTPS resource do not match.
// @evidence contracts/testing.md#independent-expectations Expected matches are literal booleans per URI.
// @evidence contracts/testing.md#distinguishing-cases Six dependency rows separate exact, direct/nested JSON globs, literal bracket/brace segments, wildcard-looking nonliteral siblings and unrelated Markdown. Six legacy reload rows separate exact files, directory identity/immediate children, deeper descendants and sibling prefixes. HTTPS is rejected by both methods; digest-aware event routing and actual notification delivery are not exercised.
// @evidence contracts/testing.md#execution-ownership This discoverable Go unit calls actual normalization and URI membership operations against an owned empty temporary root and directly assigned source snapshot. It generates candidate URIs with net/url, creates none of the candidate files, and uses no substitute operation, native child, sidecar, installed consumer or product host.
func TestProjectInputsMatchMissingExactAndGlob(t *testing.T) {
  // The matcher itself, one pattern and path for each rule of the wildcards.
  for _, row := range []struct {
    pattern, path string
    want          bool
  }{
    {"docs/a.md", "docs/a.md", true},
    {"docs/a.md", "docs/b.md", false},
    {"docs/a.md", "docs", false},
    {"docs", "docs/a.md", false},
    {"docs/*", "docs", false},
    {"docs/*", "docs/a.md", true},
    {"docs/*", "docs/nested/a.md", false},
    {"docs/a*c.md", "docs/ac.md", true},
    {"docs/a*c.md", "docs/abbc.md", true},
    {"docs/a*c.md", "docs/abb.md", false},
    {"docs/a*c.md", "docs/bac.md", false},
    {"docs/*b*", "docs/abc", true},
    {"docs/*b*", "docs/ac", false},
    {"docs/a?c.md", "docs/abc.md", true},
    {"docs/a?c.md", "docs/aéc.md", true},
    {"docs/a?c.md", "docs/ac.md", false},
    {"docs/a?c.md", "docs/abbc.md", false},
    {"docs/**", "docs", true},
    {"docs/**", "docs/a.md", true},
    {"docs/**", "docs/nested/deep/a.md", true},
    {"docs/**", "other/a.md", false},
    {"docs/**/a.md", "docs/a.md", true},
    {"docs/**/a.md", "docs/nested/deep/a.md", true},
    {"docs/**/a.md", "docs/nested/b.md", false},
    {"**/a.md", "a.md", true},
    {"**/a/**/b.md", "a/a/a/c.md", false},
    {"docs/A.md", "docs/a.md", false},
  } {
    if got := matchProjectInputGlob(strings.Split(row.pattern, "/"), strings.Split(row.path, "/"), nil); got != row.want {
      t.Errorf("%s matches %s: %t", row.pattern, row.path, got)
    }
  }
  if folded := []bool{true, false}; !matchProjectInputGlob([]string{"docs", "A*.MD"}, []string{"docs", "ab.md"}, folded) ||
    matchProjectInputGlob([]string{"Docs", "a.md"}, []string{"docs", "a.md"}, folded) {
    t.Error("a segment was not compared by the case rule of its own directory")
  }

  root := t.TempDir()
  publishedPath := func(location string) string {
    return filepath.ToSlash(pathidentity.Real(location))
  }
  snapshot, err := normalizeLSPProjectInputSnapshot(
    LSPProjectInputSnapshot{
      Root: publishedPath(root),
      Files: []string{
        publishedPath(filepath.Join(root, "docs", "missing.md")),
      },
      Globs: []string{
        publishedPath(filepath.Join(root, "api", "**", "*.json")),
        publishedPath(filepath.Join(
          root,
          "api",
          "**",
          "v[12]",
          "{openapi,swagger}.yaml",
        )),
      },
      ReloadDirectories: []string{
        publishedPath(filepath.Join(root, "config-deps")),
      },
      ReloadFiles: []string{
        publishedPath(filepath.Join(root, "lint.config.ts")),
      },
    },
    root,
  )
  if err != nil {
    t.Fatalf("normalize project input snapshot: %v", err)
  }
  if want := publishedPath(root) + "/docs/missing.md"; snapshot.Files[0] != want {
    t.Fatalf("a missing path was published as %q, want %q", snapshot.Files[0], want)
  }
  source := &NativePluginSource{
    projectInputs: snapshot,
  }

  cases := []struct {
    location string
    want     bool
  }{
    {filepath.Join(root, "docs", "missing.md"), true},
    {filepath.Join(root, "api", "openapi.json"), true},
    {filepath.Join(root, "api", "nested", "swagger.json"), true},
    {
      filepath.Join(
        root,
        "api",
        "nested",
        "v[12]",
        "{openapi,swagger}.yaml",
      ),
      true,
    },
    {filepath.Join(root, "api", "nested", "v1", "openapi.yaml"), false},
    {filepath.Join(root, "README.md"), false},
  }
  for _, tc := range cases {
    uriPath := filepath.ToSlash(tc.location)
    if filepath.VolumeName(tc.location) != "" &&
      !strings.HasPrefix(uriPath, "/") {
      uriPath = "/" + uriPath
    }
    uri := (&url.URL{
      Scheme: "file",
      Path:   uriPath,
    }).String()
    if got := source.ProjectInputMatchesURI(uri); got != tc.want {
      t.Fatalf("ProjectInputMatchesURI(%q) = %v, want %v", uri, got, tc.want)
    }
  }
  if source.ProjectInputMatchesURI("https://example.com/openapi.json") {
    t.Fatal("remote URL matched the local filesystem dependency contract")
  }

  reloadCases := []struct {
    location string
    want     bool
  }{
    {filepath.Join(root, "lint.config.ts"), true},
    {filepath.Join(root, "config-deps"), true},
    {filepath.Join(root, "config-deps", "package.json"), true},
    {filepath.Join(root, "config-deps", "nested", "package.json"), false},
    {filepath.Join(root, "config-deps-other", "package.json"), false},
    {filepath.Join(root, "README.md"), false},
  }
  for _, tc := range reloadCases {
    uriPath := filepath.ToSlash(tc.location)
    if filepath.VolumeName(tc.location) != "" &&
      !strings.HasPrefix(uriPath, "/") {
      uriPath = "/" + uriPath
    }
    uri := (&url.URL{Scheme: "file", Path: uriPath}).String()
    if got := source.ProjectInputReloadMatchesURI(uri); got != tc.want {
      t.Fatalf(
        "ProjectInputReloadMatchesURI(%q) = %v, want %v",
        uri,
        got,
        tc.want,
      )
    }
  }
  if source.ProjectInputReloadMatchesURI("https://example.com/package.json") {
    t.Fatal("remote URL matched the executable reload contract")
  }
}
