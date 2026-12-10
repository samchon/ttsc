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
  if requested == "" {
    return startup, nil
  }
  if filepath.IsAbs(requested) {
    return requested, nil
  }
  volume := filepath.VolumeName(requested)
  startupVolume := filepath.VolumeName(startup)
  if volume == "" {
    if os.IsPathSeparator(requested[0]) {
      // Windows also accepts paths rooted on the current volume.
      return startupVolume + requested, nil
    }
    return anchor(startup, requested), nil
  }
  if strings.EqualFold(volume, startupVolume) {
    return anchor(startup, requested[len(volume):]), nil
  }
  // Let the OS resolve paths relative to a Windows drive's current directory.
  if err := enterStartup(); err != nil {
    return "", err
  }
  return filepath.Abs(requested)
}

// Keep the requested components for native chdir. A parent component after a
// symbolic link can resolve differently from its lexical simplification.
func anchor(startup, relative string) string {
  if relative == "" || startup == "" || os.IsPathSeparator(startup[len(startup)-1]) {
    return startup + relative
  }
  return startup + string(os.PathSeparator) + relative
}
