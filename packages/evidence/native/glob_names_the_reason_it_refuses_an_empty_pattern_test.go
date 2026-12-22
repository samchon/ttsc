package evidence

import (
  "strings"
  "testing"
)

/**
 * Verifies a pattern that reduces to nothing is refused with the reason that
 * is true of it.
 *
 * A leading `./` is stripped before the pattern is read, so `./` and `!./`
 * reduce to an empty string without ever having been a bare exclusion marker.
 * Blaming the marker for them sends the author looking for a `!` that is
 * either absent or followed by a glob.
 *
 *  1. Compile a lone `!`, which is a marker with no glob.
 *  2. Compile `./` and `!./`, which name no path at all.
 *  3. Compile a blank, an empty segment, a parent segment and an absolute path, each with its own reason.
 *  4. Compile the nearest patterns that hold none of them and match one path each.
 *
 * @evidence contracts/testing.md#behavioral-verification newGlobSet returns the exclusion-marker error for `!` and an error naming the pattern and saying it names no path for `./` and `!./`. Every other refusal is compared as a whole sentence, and each accepted pattern must select its path.
 * @evidence contracts/testing.md#independent-expectations The expected sentences follow from what each spelling is: only a bare `!` is a marker lacking a glob, while a `./` reduces to the project root itself, so the literal fragments are authored from the pattern grammar rather than read from the compiler.
 * @evidence contracts/testing.md#distinguishing-cases The three refused spellings split on whether a marker was written at all, and the ordinary pattern is the adjacent input that must stay accepted. One trailing slash is dropped while two leave an empty segment, and a name that only begins with two dots is no parent.
 * @evidence contracts/testing.md#execution-ownership TestGlobNamesTheReasonItRefusesAnEmptyPattern is a Go unit entry in the native test process; it calls newGlobSet on in-memory strings with no filesystem, consumer install or product host.
 */
func TestGlobNamesTheReasonItRefusesAnEmptyPattern(t *testing.T) {
  _, err := newGlobSet([]string{"!"})
  if err == nil || !strings.Contains(err.Error(), "exclusion marker '!' must be followed by a glob") {
    t.Fatalf("a lone marker must say it needs a glob, got %v", err)
  }
  for _, pattern := range []string{"./", "!./"} {
    _, err := newGlobSet([]string{pattern, "docs/**"})
    if err == nil ||
      !strings.Contains(err.Error(), "'"+pattern+"'") ||
      !strings.Contains(err.Error(), "names no path below the project root") ||
      strings.Contains(err.Error(), "exclusion marker") {
      t.Fatalf("%q must be refused as naming no path, got %v", pattern, err)
    }
  }
  for pattern, reason := range map[string]string{
    "":              "glob strings must not be empty",
    " \t":           "glob strings must not be empty",
    "docs//a.md":    "glob 'docs//a.md' contains an empty path segment",
    "docs/a//":      "glob 'docs/a//' contains an empty path segment",
    "../docs/**":    "glob '../docs/**' escapes the project root through '..'",
    "docs/../a.md":  "glob 'docs/../a.md' escapes the project root through '..'",
    "!docs/..":      "glob '!docs/..' escapes the project root through '..'",
    `docs\..\a.md`:  `glob 'docs\..\a.md' escapes the project root through '..'`,
    "/docs/**":      "glob '/docs/**' is absolute; every files pattern must be project-relative",
    `\docs\**`:      `glob '\docs\**' is absolute; every files pattern must be project-relative`,
  } {
    if _, err := newGlobSet([]string{pattern, "docs/**"}); err == nil || err.Error() != reason {
      t.Errorf("%q: %v, want %s", pattern, err, reason)
    }
  }
  for pattern, path := range map[string]string{
    "docs/**":     "docs/a/b.md",
    "docs/a/":     "docs/a",
    "././docs/a":  "docs/a",
    "docs/..a.md": "docs/..a.md",
  } {
    if set, err := newGlobSet([]string{pattern}); err != nil || !set.matches(path) {
      t.Errorf("%q must select %q: %v", pattern, path, err)
    }
  }
}
