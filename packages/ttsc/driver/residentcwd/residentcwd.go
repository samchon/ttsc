// Package residentcwd resolves directory requests for a process that serves
// multiple projects from a fixed startup directory.
package residentcwd

import (
  "os"
  "path/filepath"
  "strings"
)

// Resolve anchors a requested directory to startup. Absolute paths pass
// through and an empty request selects startup. When Windows needs the native
// working directory for a drive-relative request, enterStartup restores it.
//
// @evidence contracts/common.md#principled-implementation Paths with an independent base retain it. Other paths use the startup directory or its native drive context.
// @evidence contracts/common.md#clear-and-simple-design One resolver shares directory semantics across resident services. Callers own process-directory changes.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Drive-relative requests use native resolution under the startup context.
// @evidence contracts/common.md#meaningful-documentation The entry states the base, empty and absolute cases, and the callback's effect.
// @evidence contracts/portability.md#os-neutral-implementation Filepath and os classify native volumes and separators.
// @evidence contracts/performance.md#efficient-algorithms Absolute and empty requests pass through. Ordinary relative paths use lexical path work, and drive-relative paths resolve through the operating system.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Resolving one path retains no reusable result.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Resolution holds no resources after it returns.
func Resolve(startup, requested string, enterStartup func() error) (string, error) {
  return resolveWith(startup, requested, enterStartup, filepath.IsAbs, filepath.VolumeName, os.IsPathSeparator, filepath.Separator, filepath.Abs)
}

func resolveWith(
  startup, requested string,
  enterStartup func() error,
  isAbs func(string) bool,
  volumeName func(string) string,
  isSep func(uint8) bool,
  sep rune,
  abs func(string) (string, error),
) (string, error) {
  if requested == "" {
    return startup, nil
  }
  if isAbs(requested) {
    return requested, nil
  }
  volume := volumeName(requested)
  startupVolume := volumeName(startup)
  if volume == "" {
    if isSep(requested[0]) {
      // Windows also accepts paths rooted on the current volume.
      return startupVolume + requested, nil
    }
    return anchorWith(startup, requested, isSep, sep), nil
  }
  if strings.EqualFold(volume, startupVolume) {
    return anchorWith(startup, requested[len(volume):], isSep, sep), nil
  }
  // Let the OS resolve paths relative to a Windows drive's current directory.
  if err := enterStartup(); err != nil {
    return "", err
  }
  return abs(requested)
}

// Keep the requested components for native chdir. A parent component after a
// symbolic link can resolve differently from its lexical simplification.
func anchorWith(startup, relative string, isSep func(uint8) bool, sep rune) string {
  if relative == "" || startup == "" || isSep(startup[len(startup)-1]) {
    return startup + relative
  }
  return startup + string(sep) + relative
}
