package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies files patterns reject every Windows path form that carries a drive
 * identity, including drive-relative paths.
 *
 * `C:docs/spec.md` is not absolute according to the Windows path API, but it is
 * still resolved against drive C rather than the project root. Accepting it
 * would violate the project-relative contract while looking superficially safe.
 *
 *  1. Compile an ordinary project-relative pattern.
 *  2. Compile drive-absolute and drive-relative patterns.
 *  3. Assert only the project-relative form is accepted.
 *
 * @evidence contracts/testing.md#behavioral-verification newGlobSet must accept `docs/**\/*.md` and must refuse `C:\docs\**\*.md` and `C:docs\**\*.md` as absolute patterns, with the repair.
 * @evidence contracts/testing.md#independent-expectations The expectations are authored from the project-relative contract: a drive-letter path, including the drive-relative `C:docs`, resolves against a drive rather than the project root and must be refused wherever the test runs.
 * @evidence contracts/testing.md#distinguishing-cases A drive-absolute and a drive-relative spelling against an ordinary relative pattern. The reason is required, so a refusal of the pattern for its backslashes does not pass.
 * @evidence contracts/testing.md#execution-ownership TestGlobRejectsWindowsDrivePaths is a Go unit entry in the native test process; it calls newGlobSet on in-memory strings with no filesystem, consumer install or product host.
 */
func TestGlobRejectsWindowsDrivePaths(t *testing.T) {
  if _, err := newGlobSet([]string{"docs/**/*.md"}); err != nil {
    t.Fatalf("project-relative glob was rejected: %v", err)
  }
  for _, pattern := range []string{`C:\docs\**\*.md`, `C:docs\**\*.md`} {
    if _, err := newGlobSet([]string{pattern}); err == nil || !strings.Contains(err.Error(), "is absolute; every files pattern must be project-relative") {
      t.Errorf("drive path %q must be refused as absolute, got %v", pattern, err)
    }
  }
}
