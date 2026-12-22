package evidence

import (
  "errors"
  "path/filepath"
  "strings"
  "unicode/utf8"
)

type globSet struct {
  Patterns []globPattern
}

type globPattern struct {
  Raw      string
  Segments []string
  Exclude  bool
}

func newGlobSet(patterns []string) (globSet, error) {
  set := globSet{Patterns: make([]globPattern, 0, len(patterns))}
  positive := false
  for _, raw := range patterns {
    pattern, err := compileGlob(raw)
    if err != nil {
      return globSet{}, err
    }
    if !pattern.Exclude {
      positive = true
    }
    set.Patterns = append(set.Patterns, pattern)
  }
  if !positive {
    return globSet{}, errors.New("the files array must contain at least one positive glob")
  }
  return set, nil
}

func compileGlob(raw string) (globPattern, error) {
  if strings.TrimSpace(raw) == "" {
    return globPattern{}, errors.New("glob strings must not be empty")
  }
  exclude := strings.HasPrefix(raw, "!")
  value := raw
  if exclude {
    value = strings.TrimPrefix(value, "!")
  }
  value = strings.ReplaceAll(value, "\\", "/")
  for strings.HasPrefix(value, "./") {
    value = strings.TrimPrefix(value, "./")
  }
  if value == "" {
    if exclude && strings.TrimPrefix(raw, "!") == "" {
      return globPattern{}, errors.New("the exclusion marker '!' must be followed by a glob")
    }
    return globPattern{}, errors.New("glob '" + raw + "' names no path below the project root")
  }
  if filepath.IsAbs(value) ||
    hasWindowsDrivePrefix(value) ||
    strings.HasPrefix(value, "/") {
    return globPattern{}, errors.New("glob '" + raw + "' is absolute; every files pattern must be project-relative")
  }
  value = strings.TrimSuffix(value, "/")
  segments := strings.Split(value, "/")
  for _, segment := range segments {
    if segment == "" {
      return globPattern{}, errors.New("glob '" + raw + "' contains an empty path segment")
    }
    if segment == ".." {
      return globPattern{}, errors.New("glob '" + raw + "' escapes the project root through '..'")
    }
  }
  return globPattern{Raw: raw, Segments: segments, Exclude: exclude}, nil
}

func hasWindowsDrivePrefix(value string) bool {
  if len(value) < 2 || value[1] != ':' {
    return false
  }
  letter := value[0]
  return (letter >= 'A' && letter <= 'Z') ||
    (letter >= 'a' && letter <= 'z')
}

func (set globSet) matches(path string) bool {
  return set.matchesSegments(splitProjectPath(path))
}

func (set globSet) matchesSegments(segments []string) bool {
  included := false
  for _, pattern := range set.Patterns {
    if !matchGlobSegments(pattern.Segments, segments) {
      continue
    }
    if pattern.Exclude {
      included = false
    } else {
      included = true
    }
  }
  return included
}

// couldMatchDescendant reports whether a file below directory may be selected,
// which is what decides whether a walk opens the directory at all.
//
// Patterns are applied in their configured order, as matches applies them. An
// exclusion closes the directory only when it covers every descendant, so a
// `!vendor/**` keeps the walk out of vendor while a `!**/*.spec.ts` closes
// nothing, and a later positive pattern opens the directory again.
func (set globSet) couldMatchDescendant(directory string) bool {
  return set.couldMatchBelow(splitProjectPath(directory))
}

func (set globSet) couldMatchBelow(prefix []string) bool {
  included := false
  for _, pattern := range set.Patterns {
    if pattern.Exclude {
      included = included && !pattern.coversDescendants(prefix)
      continue
    }
    included = included || couldMatchGlobBelow(pattern.Segments, prefix)
  }
  return included
}

// coversDescendants reports whether pattern matches every path below directory.
// A trailing `**` matches any remainder, so matching the directory is enough.
func (pattern globPattern) coversDescendants(directory []string) bool {
  return pattern.Segments[len(pattern.Segments)-1] == "**" &&
    matchGlobSegments(pattern.Segments, directory)
}

func couldMatchGlobBelow(pattern []string, prefix []string) bool {
  for index := 0; index < len(prefix); index++ {
    if index >= len(pattern) {
      return false
    }
    if pattern[index] == "**" {
      return true
    }
    if !matchGlobSegment(pattern[index], prefix[index]) {
      return false
    }
  }
  return len(prefix) < len(pattern)
}

func splitProjectPath(value string) []string {
  if strings.IndexByte(value, '\\') >= 0 {
    value = strings.ReplaceAll(value, "\\", "/")
  }
  for strings.HasPrefix(value, "./") {
    value = value[2:]
  }
  value = strings.Trim(value, "/")
  if value == "" {
    return nil
  }
  return strings.Split(value, "/")
}

func matchGlobSegments(pattern []string, path []string) bool {
  patternIndex := 0
  pathIndex := 0
  starPattern := -1
  starPath := 0
  for pathIndex < len(path) {
    switch {
    case patternIndex < len(pattern) && pattern[patternIndex] == "**":
      starPattern = patternIndex
      starPath = pathIndex
      patternIndex++
    case patternIndex < len(pattern) && matchGlobSegment(pattern[patternIndex], path[pathIndex]):
      patternIndex++
      pathIndex++
    case starPattern >= 0:
      patternIndex = starPattern + 1
      starPath++
      pathIndex = starPath
    default:
      return false
    }
  }
  for patternIndex < len(pattern) && pattern[patternIndex] == "**" {
    patternIndex++
  }
  return patternIndex == len(pattern)
}

func matchGlobSegment(pattern string, value string) bool {
  if pattern == "*" {
    return true
  }
  if !strings.ContainsAny(pattern, "*?") {
    return pattern == value
  }
  patternIndex := 0
  valueIndex := 0
  starPattern := -1
  starValue := 0
  for valueIndex < len(value) {
    if patternIndex < len(pattern) {
      pb := pattern[patternIndex]
      if pb == '*' {
        starPattern = patternIndex
        starValue = valueIndex
        patternIndex++
        continue
      }
      if pb == '?' {
        _, valueSize := utf8.DecodeRuneInString(value[valueIndex:])
        patternIndex++
        valueIndex += valueSize
        continue
      }
      if pb < utf8.RuneSelf && value[valueIndex] < utf8.RuneSelf {
        if pb == value[valueIndex] {
          patternIndex++
          valueIndex++
          continue
        }
      } else {
        pr, patternSize := utf8.DecodeRuneInString(pattern[patternIndex:])
        vr, valueSize := utf8.DecodeRuneInString(value[valueIndex:])
        if pr == vr {
          patternIndex += patternSize
          valueIndex += valueSize
          continue
        }
      }
    }
    if starPattern >= 0 {
      _, valueSize := utf8.DecodeRuneInString(value[starValue:])
      starValue += valueSize
      valueIndex = starValue
      patternIndex = starPattern + 1
      continue
    }
    return false
  }
  for patternIndex < len(pattern) && pattern[patternIndex] == '*' {
    patternIndex++
  }
  return patternIndex == len(pattern)
}
