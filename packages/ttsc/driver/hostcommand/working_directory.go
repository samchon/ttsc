package hostcommand

import "path/filepath"

// WorkingDirectory returns the absolute and clean project folder of a host:
// override, the value of its option --cwd, or the folder that getwd answers when
// that is empty. A relative override starts at the folder of the process.
//
// It neither asks whether the folder exists nor follows a link. The error is the
// one of getwd or of the system, and the caller says what it was doing.
//
// @evidence contracts/common.md#principled-implementation A host relates absolute output names to this folder, which a relative one cannot do.
// @evidence contracts/common.md#clear-and-simple-design The hosts take the folder from here, and each keeps its own words for a failure.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A folder that cannot be found out is an error and no relative path.
// @evidence contracts/common.md#meaningful-documentation The comment states the order of the sources, the start of a relative folder and what is not checked.
// @evidence contracts/portability.md#os-neutral-implementation filepath.Abs knows the drives and separators of the system.
// @evidenceExclude contracts/performance.md#efficient-algorithms It joins two paths at most.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A command asks once.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is opened or kept.
func WorkingDirectory(override string, getwd func() (string, error)) (string, error) {
  if override != "" {
    return filepath.Abs(override)
  }
  folder, err := getwd()
  if err != nil {
    return "", err
  }
  return filepath.Clean(folder), nil
}
