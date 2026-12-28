package configevaluations

import (
  "os"
  "path/filepath"
  "strings"
)

// PhysicalPath returns the absolute path of a config input behind every link, as
// Node's realpath names it, or nil when nothing exists there. A path on a mapped
// Windows drive stays on the drive, where Node names the share
// (PhysicalPathWitness).
//
// filepath.EvalSymlinks refuses a path below a Windows junction and returns a
// path that ends at one as it is, so both are followed link by link.
//
// @evidence contracts/common.md#principled-implementation The operating system resolves the path, and only a path it refuses or leaves at a link is followed through the links it reports.
// @evidence contracts/common.md#clear-and-simple-design One resolver serves the proof a plugin reports for a JSON config and the comparison of a kept evaluation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path without a target answers nil, never its own spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states the result, the missing case and why links are followed by hand.
// @evidence contracts/portability.md#os-neutral-implementation Links are recognized by os.Readlink on every platform, which covers junctions without a test of the platform.
// @evidence contracts/performance.md#efficient-algorithms An ordinary path takes one resolution and one question whether a link is left. A linked one takes one more per link, at most 255.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The answer is an observation of the present state, so an earlier one cannot replace it.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No handle outlives the call and nothing is retained.
func PhysicalPath(file string) *string {
  return physicalPath(file, false, nil)
}

// PhysicalLocation follows links even when the last target is absent. It
// identifies where a creation or deletion can affect a read. Only PhysicalPath
// can confirm an existing target.
//
// @evidence contracts/common.md#principled-implementation An absent read can change when the target appears at the end of a dangling link.
// @evidence contracts/common.md#clear-and-simple-design Both questions share one walk and differ only at a missing target.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A cycle or an inaccessible target cannot certify a location.
// @evidence contracts/common.md#meaningful-documentation The comment distinguishes routing an edit from proving an existing file.
// @evidence contracts/portability.md#os-neutral-implementation The walk follows native links and junctions and recognizes native missing errors.
// @evidence contracts/performance.md#efficient-algorithms Each unresolved target searches its ancestors for a link with at most 255 hops.
// @evidence contracts/performance.md#reuse-equivalent-work The last link search also decides when an absent location has no more links to follow.
// @evidence contracts/performance.md#bound-retention-and-release-resources Only one path escapes the bounded walk.
func PhysicalLocation(file string) *string {
  return physicalPath(file, true, nil)
}

// VisitPhysicalLocations reports the spellings reached by following each
// link, including an absent target. An edit to an intermediate link can
// change an input even when neither endpoint was reported (#3238).
//
// @evidence contracts/common.md#principled-implementation The same native walk that handles dangling locations exposes each substitution before following the next.
// @evidence contracts/common.md#clear-and-simple-design The callback lets the caller index names without keeping a second list.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A visited path is a dependency, never proof that a file exists there.
// @evidence contracts/common.md#meaningful-documentation The comment explains why the terminal location alone cannot select notifications.
// @evidence contracts/portability.md#os-neutral-implementation Native path operations and Readlink follow symbolic links and Windows junctions.
// @evidence contracts/performance.md#efficient-algorithms An ordinary file needs one resolution. Only a changed spelling or a failed lookup searches its parents for links, for at most 255 hops.
// @evidence contracts/performance.md#reuse-equivalent-work The native resolution already supplies the final spelling when no further link is visible.
// @evidence contracts/performance.md#bound-retention-and-release-resources The walk and its visited set end with the call. The consumer owns the reported names.
func VisitPhysicalLocations(file string, visit func(string)) {
  if target := physicalPath(file, true, visit); target != nil {
    visit(*target)
  }
}

func physicalPath(file string, includeMissing bool, visit func(string)) *string {
  resolved, err := filepath.Abs(file)
  if err != nil {
    return nil
  }
  var terminal *string
  seen := make(map[string]struct{})
  for range 255 {
    if _, exists := seen[resolved]; exists {
      return terminal
    }
    seen[resolved] = struct{}{}
    var evalErr error
    if terminal == nil {
      var evaluated string
      evaluated, evalErr = filepath.EvalSymlinks(resolved)
      if evalErr == nil {
        evaluated, evalErr = filepath.Abs(evaluated)
        if evalErr != nil {
          return nil
        }
        if _, linkErr := os.Readlink(evaluated); linkErr == nil {
          resolved = evaluated
        } else {
          if _, statErr := os.Stat(evaluated); statErr != nil {
            return nil
          }
          // Additional substitutions describe dependencies. They cannot
          // override a native resolution, even when a parent step follows a link.
          terminal = &evaluated
          if visit == nil || evaluated == resolved {
            return terminal
          }
        }
      }
    }
    next, ok := followPathLink(resolved, visit)
    if !ok || terminal != nil && next == *terminal {
      if includeMissing && os.IsNotExist(evalErr) {
        location := filepath.Clean(resolved)
        return &location
      }
      return terminal
    }
    if visit != nil {
      visitSubstitution(next, visit)
    }
    resolved = next
  }
  return terminal
}

// followPathLink substitutes the outermost link. Keep the target verbatim
// until the next component walk. Joining pivot/../data would discard pivot
// before the filesystem can follow it to another directory (#3238).
func followPathLink(location string, visit func(string)) (string, bool) {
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

const parentStep = string(filepath.Separator) + ".." + string(filepath.Separator)

// A parent step depends on the directory immediately before it. The next
// substitution or native resolution supplies the path beyond that directory.
func visitSubstitution(name string, visit func(string)) {
  sep := string(filepath.Separator)
  prefix, _, _ := strings.Cut(name+sep, parentStep)
  visit(filepath.Clean(prefix))
}
