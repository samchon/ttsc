//go:build !windows

package lspserver

import (
  "path/filepath"
  "strings"
)

func physicalProjectInputPath(location string) (string, error) {
  return filepath.EvalSymlinks(location)
}

func projectInputPhysicalPathKey(location string) string {
  return filepath.ToSlash(realProjectInputPath(location))
}

func projectInputPathKey(location string) string {
  return foldProjectInputPathKey(filepath.ToSlash(filepath.Clean(filepath.FromSlash(location))), projectInputDirectoryIgnoresCase)
}

// foldProjectInputPathKey folds the segments of key whose directory ignores
// the letter case. EvalSymlinks repeats the case it was asked with, so an input
// declared as Rules.json would never meet the change of rules.json that macOS
// reports (samchon/ttsc#3711).
//
// ignores is nil where names always differ by letter case. It does not know a
// directory that is missing. One would be made on the volume of its parent, so
// the parent's answer holds for it.
func foldProjectInputPathKey(key string, ignores func(directory string) (ignored, known bool)) string {
  if ignores == nil || !filepath.IsAbs(key) {
    return key
  }
  segments := strings.Split(key, "/")
  folded, missing := false, false
  end := 0
  for index, segment := range segments[1:] {
    if !missing {
      if ignored, known := ignores(key[:max(end, 1)]); known {
        folded = ignored
      } else {
        missing = true
      }
    }
    if folded {
      segments[index+1] = strings.ToLower(segment)
    }
    end += len(segment) + 1
  }
  return strings.Join(segments, "/")
}
