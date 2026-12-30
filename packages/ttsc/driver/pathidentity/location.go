package pathidentity

import (
  "os"
  "path/filepath"
  "strings"
)

// Follow walks through every link of path. It returns the file or folder at the
// end and true, or the place where a missing one would be made and false. The
// place is empty where none can be told: links that lead to each other, more
// than 255 of them, or a folder that cannot be asked.
//
// visit, which may be nil, gets the path that each link leads to. An input can
// change by an edit of any of them, although no caller named it (#3238).
//
// filepath.EvalSymlinks refuses a path below a Windows junction and returns a
// path that ends at one as it is, so both are followed link by link.
//
// @evidence contracts/common.md#principled-implementation The system resolves the path, and only a path that it refuses or leaves at a link is followed through the links it reports.
// @evidence contracts/common.md#clear-and-simple-design One walk answers for existing and missing files and reports its steps, so its callers cannot differ in how they follow a link.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A circle and a refused folder give no place. A missing file gives its place, never the claim that it exists.
// @evidence contracts/common.md#meaningful-documentation The comment states both answers, the empty one, the reported steps and why links are followed by hand.
// @evidence contracts/portability.md#os-neutral-implementation os.Readlink recognizes the links of every system, which covers junctions without a test of the system.
// @evidence contracts/performance.md#efficient-algorithms An ordinary path takes one resolution and one question whether a link is left. A linked one searches its folders once per link, at most 255 times.
// @evidence contracts/performance.md#reuse-equivalent-work A resolution that ended without a link is not repeated while the remaining steps are reported.
// @evidence contracts/performance.md#bound-retention-and-release-resources The seen paths end with the call, and no handle outlives it.
func Follow(path string, visit func(string)) (place string, exists bool) {
  resolved, err := filepath.Abs(path)
  if err != nil {
    return "", false
  }
  terminal := ""
  seen := make(map[string]struct{})
  for range 255 {
    if _, again := seen[resolved]; again {
      break
    }
    seen[resolved] = struct{}{}
    var evalErr error
    if terminal == "" {
      var evaluated string
      evaluated, evalErr = filepath.EvalSymlinks(resolved)
      if evalErr == nil {
        evaluated, evalErr = filepath.Abs(evaluated)
        if evalErr != nil {
          return "", false
        }
        if _, linkErr := os.Readlink(evaluated); linkErr == nil {
          resolved = evaluated
        } else {
          if _, statErr := os.Stat(evaluated); statErr != nil {
            return "", false
          }
          // Additional substitutions describe dependencies. They cannot
          // override a native resolution, even when a parent step follows a link.
          terminal = evaluated
          if visit == nil || evaluated == resolved {
            return terminal, true
          }
        }
      }
    }
    next, ok := followLink(resolved, visit)
    if !ok || terminal != "" && next == terminal {
      if os.IsNotExist(evalErr) {
        return filepath.Clean(resolved), false
      }
      break
    }
    if visit != nil {
      visitSubstitution(next, visit)
    }
    resolved = next
  }
  return terminal, terminal != ""
}

// Location returns the place of path: the physical path of an existing file or
// folder, and for a missing one the path that it would be made at. A link
// without a target therefore gives the place of its target, where Real keeps the
// link as a name. A path without a place, such as one through links that lead to
// each other, gives the answer of Real.
//
// @evidence contracts/common.md#principled-implementation Existing files take the system's answer. Missing ones take the place behind every link, whose existing folder then gets its physical spelling.
// @evidence contracts/common.md#clear-and-simple-design Physical, Follow and Real answer in this order, and no link is read by a rule of its own.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The answer from the middle of a circle would depend on where the walk gave up, so such a path keeps its names.
// @evidence contracts/common.md#meaningful-documentation The comment states the answer for each state and the difference from Real.
// @evidence contracts/portability.md#os-neutral-implementation Physical expands short names on Windows, also those of the folders above a missing file.
// @evidence contracts/performance.md#efficient-algorithms An existing path costs one resolution. A missing one adds the walk over its links and one resolution for each name below the nearest folder.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Links and folders change, so each call asks anew. A caller with many paths keeps the answers for its own batch.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Location(path string) string {
  plain := Plain(path)
  if absolute, err := filepath.Abs(plain); err == nil {
    if physical, err := Physical(absolute); err == nil {
      return filepath.Clean(physical)
    }
  }
  if place, _ := Follow(plain, nil); place != "" {
    return Real(place)
  }
  return Real(plain)
}

// followLink substitutes the outermost link. Keep the target verbatim until the
// next component walk. Joining pivot/../data would discard pivot before the
// filesystem can follow it to another directory (#3238).
func followLink(location string, visit func(string)) (string, bool) {
  for i := len(filepath.VolumeName(location)) + 1; i <= len(location); i++ {
    if i < len(location) && !os.IsPathSeparator(location[i]) {
      continue
    }
    probe := location[:i]
    if target, err := os.Readlink(probe); err == nil {
      // This link may follow a parent step beyond the prefix that
      // visitSubstitution could safely report before this walk.
      if visit != nil && strings.Contains(probe, parentStep) {
        visit(filepath.Clean(probe))
      }
      if !filepath.IsAbs(target) {
        directory, _ := filepath.Split(probe)
        target = directory + target
      }
      return filepath.FromSlash(target) + location[i:], true
    }
  }
  return "", false
}

const parentStep = separator + ".." + separator

// A parent step depends on the directory immediately before it. The next
// substitution or native resolution supplies the path beyond that directory.
func visitSubstitution(name string, visit func(string)) {
  prefix, _, _ := strings.Cut(name+separator, parentStep)
  visit(filepath.Clean(prefix))
}
