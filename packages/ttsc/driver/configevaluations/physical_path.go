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
  return physicalPath(file, false)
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
  return physicalPath(file, true)
}

func physicalPath(file string, includeMissing bool) *string {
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
      if _, linkErr := os.Readlink(evaluated); linkErr != nil {
        if _, statErr := os.Stat(evaluated); statErr != nil {
          return nil
        }
        return &evaluated
      }
      resolved = evaluated
    }
    next, ok := followNearestLink(resolved)
    if !ok {
      if includeMissing && os.IsNotExist(evalErr) {
        location := resolved
        return &location
      }
      return nil
    }
    resolved = next
  }
  return nil
}

// followNearestLink follows the nearest link-like ancestor and reattaches its
// remaining suffix. Windows junction children can be opened and os.Readlink
// exposes the junction itself even when EvalSymlinks rejects the complete child
// path.
func followNearestLink(location string) (string, bool) {
  probe := filepath.Clean(location)
  suffix := make([]string, 0)
  for {
    if target, err := os.Readlink(probe); err == nil {
      if !filepath.IsAbs(target) {
        target = filepath.Join(filepath.Dir(probe), target)
      }
      for i := len(suffix) - 1; i >= 0; i-- {
        target = filepath.Join(target, suffix[i])
      }
      absolute, absErr := filepath.Abs(target)
      if absErr != nil {
        return "", false
      }
      return filepath.Clean(absolute), true
    }
    parent := filepath.Dir(probe)
    if parent == probe {
      return "", false
    }
    suffix = append(suffix, filepath.Base(probe))
    probe = parent
  }
}
