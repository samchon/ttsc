package configevaluations

import (
  "os"
  "path/filepath"
)

// PhysicalPath returns the absolute path of a config input behind every link, as
// Node's realpath names it, or nil when nothing exists there.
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
  resolved = filepath.Clean(resolved)
  seen := make(map[string]struct{})
  for range 255 {
    if _, exists := seen[resolved]; exists {
      return nil
    }
    seen[resolved] = struct{}{}
    evaluated, evalErr := filepath.EvalSymlinks(resolved)
    if evalErr == nil {
      evaluated, evalErr = filepath.Abs(evaluated)
      if evalErr != nil {
        return nil
      }
      evaluated = filepath.Clean(evaluated)
      // EvalSymlinks can jump over several entries. When collecting
      // dependencies expose the next spelling before accepting the last.
      if visit != nil && evaluated != resolved {
        if next, ok := followPathLink(resolved, true); ok && next != evaluated {
          visit(next)
          resolved = next
          continue
        }
      }
      if _, linkErr := os.Readlink(evaluated); linkErr != nil {
        if _, statErr := os.Stat(evaluated); statErr != nil {
          return nil
        }
        return &evaluated
      }
      resolved = evaluated
    }
    next, ok := followPathLink(resolved, visit != nil)
    if !ok {
      if includeMissing && os.IsNotExist(evalErr) {
        location := resolved
        return &location
      }
      return nil
    }
    if visit != nil {
      visit(next)
    }
    resolved = next
  }
  return nil
}

// followPathLink reattaches the suffix below a link. When collecting
// dependencies, start at the outermost link. An absolute file link could
// otherwise hide every directory link above it. Terminal lookups can take
// the nearest one, including a junction that EvalSymlinks could not follow.
func followPathLink(location string, outermost bool) (string, bool) {
  probe := filepath.Clean(location)
  var destination, suffix string
  for {
    if target, err := os.Readlink(probe); err == nil {
      if !filepath.IsAbs(target) {
        target = filepath.Join(filepath.Dir(probe), target)
      }
      destination, suffix = target, location[len(probe):]
      if !outermost {
        break
      }
    }
    parent := filepath.Dir(probe)
    if parent == probe {
      break
    }
    probe = parent
  }
  if destination == "" {
    return "", false
  }
  absolute, err := filepath.Abs(filepath.Join(destination, suffix))
  return filepath.Clean(absolute), err == nil
}
