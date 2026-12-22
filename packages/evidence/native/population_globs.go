package evidence

import (
  "sort"
  "strconv"
  "strings"
)

// populationGlobs holds the glob sets that the configured populations of one
// artifact kind select with below one base, each distinct set once.
//
// A loader asks it about every directory and file it meets. Many claims
// usually cite the same documents with the same globs, so asking each
// population would repeat one comparison as often as the globs are written.
type populationGlobs []globSet

// configuredGlobs collects the sets of one kind below one base.
//
// The base is compared here, because a walk covers one base at a time and the
// patterns of another base say nothing about a path inside this one. Without
// that comparison a project-rooted `docs/**` would sweep in the `docs`
// directory of every declared root.
//
// A package reference is left out. It reads an installed package from disk and
// its globs resolve against the package root. Matched against a
// project-relative path, `lib/**` would claim the project's own `lib/`.
func configuredGlobs(config graphConfig, kind artifactKind, base populationBase) populationGlobs {
  globs := populationGlobs{}
  seen := map[string]bool{}
  add := func(candidate populationBase, files globSet) {
    if candidate.Absolute != base.Absolute {
      return
    }
    if key := files.key(); !seen[key] {
      seen[key] = true
      globs = append(globs, files)
    }
  }
  for _, claim := range config.Claims {
    if claim.Type == kind {
      add(claim.Base, claim.Files)
    }
    for _, reference := range claim.References {
      if reference.Type == kind && reference.Package == "" {
        add(reference.Base, reference.Files)
      }
    }
  }
  return globs
}

// matches reports whether a population selects the file.
func (globs populationGlobs) matches(path string) bool {
  segments := splitProjectPath(path)
  for _, set := range globs {
    if set.matchesSegments(segments) {
      return true
    }
  }
  return false
}

// couldMatchDescendant reports whether a population may select a file below
// the directory.
func (globs populationGlobs) couldMatchDescendant(directory string) bool {
  prefix := splitProjectPath(directory)
  for _, set := range globs {
    if set.couldMatchBelow(prefix) {
      return true
    }
  }
  return false
}

// key names the selection below one base. The order of the sets does not
// matter, because a traversal combines them by union.
func (globs populationGlobs) key(base populationBase) string {
  keys := make([]string, 0, len(globs)+1)
  for _, set := range globs {
    keys = append(keys, set.key())
  }
  sort.Strings(keys)
  return joinKeyParts(append([]string{base.Absolute}, keys...))
}

// key names the ordered patterns of one set by what they match.
func (set globSet) key() string {
  parts := make([]string, 0, len(set.Patterns))
  for _, pattern := range set.Patterns {
    marker := "0:"
    if pattern.Exclude {
      marker = "1:"
    }
    parts = append(parts, marker+strings.Join(pattern.Segments, "/"))
  }
  return joinKeyParts(parts)
}

// joinKeyParts prefixes each part with its length, so no two lists of parts
// share a key.
func joinKeyParts(parts []string) string {
  var key strings.Builder
  for _, part := range parts {
    key.WriteString(strconv.Itoa(len(part)))
    key.WriteByte(':')
    key.WriteString(part)
  }
  return key.String()
}
