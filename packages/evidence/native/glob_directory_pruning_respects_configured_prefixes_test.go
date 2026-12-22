package evidence

import (
  "testing"
)

/**
 * Verifies directory pruning follows the configured patterns instead of a
 * hard-coded list of ignored folder names.
 *
 * The filesystem walk may skip a subtree exactly when no file below it can be
 * selected. Opening an excluded `node_modules` costs a full traversal per cycle
 * and lets one unreadable entry in it fail the population, while skipping a
 * directory some later pattern selects would lose its files without a word.
 *
 *  1. Compile positive patterns alone, then with exclusions and re-inclusions.
 *  2. Ask each set about directories it can and cannot select from.
 *  3. Assert folder names alone never decide, and pattern order does.
 *
 * @evidence contracts/testing.md#behavioral-verification couldMatchDescendant is asked about one directory per vector over sets built by newGlobSet; a wrong answer names the patterns and the directory.
 * @evidence contracts/testing.md#independent-expectations The expected answers are authored from the documented left-to-right rule: an exclusion removes what it matches, a later positive pattern brings it back, and folder names such as `lib` or `node_modules` are ordinary segments.
 * @evidence contracts/testing.md#distinguishing-cases A scoped prefix and a leading `**` fix the positive half. An exclusion ending in `**` closes the directory it names and everything below it, but not its parent or a sibling sharing its prefix; one that covers only some descendants closes nothing; a positive pattern after the exclusion reopens only its own path, and one before it does not.
 * @evidence contracts/testing.md#execution-ownership TestGlobDirectoryPruningRespectsConfiguredPrefixes is a Go unit entry in the native test process; it calls newGlobSet and couldMatchDescendant on in-memory strings with no filesystem, consumer install or product host.
 */
func TestGlobDirectoryPruningRespectsConfiguredPrefixes(t *testing.T) {
  for _, group := range []struct {
    patterns    []string
    descended   []string
    unreachable []string
  }{
    {
      patterns:    []string{"lib/contracts/**"},
      descended:   []string{"lib", "lib/contracts"},
      unreachable: []string{"docs", "lib/other"},
    },
    {
      patterns:  []string{"**/*.md"},
      descended: []string{"node_modules/package"},
    },
    {
      patterns:    []string{"**/*.md", "!node_modules/**", "!packages/**/dist/**"},
      descended:   []string{"docs", "node_modules_docs", "packages", "packages/api"},
      unreachable: []string{"node_modules", "node_modules/pkg/docs", "packages/dist", "packages/api/dist", "packages/api/dist/docs"},
    },
    {
      patterns:  []string{"**/*.md", "!docs/*.md", "!drafts/*/**", "!**/*.spec.md", "!legacy"},
      descended: []string{"docs", "docs/guide", "drafts", "legacy"},
    },
    {
      patterns:    []string{"**/*.md", "!vendor/**", "vendor/kept/**"},
      descended:   []string{"vendor", "vendor/kept", "vendor/kept/deep"},
      unreachable: []string{"vendor/other"},
    },
    {
      patterns:    []string{"vendor/kept/**", "!vendor/**"},
      unreachable: []string{"vendor", "vendor/kept"},
    },
  } {
    set, err := newGlobSet(group.patterns)
    if err != nil {
      t.Fatal(err)
    }
    for _, directory := range group.descended {
      if !set.couldMatchDescendant(directory) {
        t.Errorf("%q pruned %q, below which it can select a file", group.patterns, directory)
      }
    }
    for _, directory := range group.unreachable {
      if set.couldMatchDescendant(directory) {
        t.Errorf("%q descends %q, below which it can select nothing", group.patterns, directory)
      }
    }
  }
}
