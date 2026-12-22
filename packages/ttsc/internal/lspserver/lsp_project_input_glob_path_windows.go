//go:build windows

package lspserver

import (
  "path/filepath"
  "strings"
)

func newProjectInputGlobSubject(location string) projectInputGlobSubject {
  resolved := resolveWindowsProjectInputPath(location)
  if !resolved.found {
    return projectInputGlobSubject{}
  }
  segments, caseSensitive := windowsProjectInputSegments(resolved)
  return projectInputGlobSubject{
    found:         true,
    volume:        strings.ToLower(filepath.ToSlash(filepath.VolumeName(resolved.physical))),
    segments:      segments,
    caseSensitive: caseSensitive,
  }
}
