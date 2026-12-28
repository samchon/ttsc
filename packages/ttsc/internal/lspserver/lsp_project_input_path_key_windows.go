//go:build windows

package lspserver

import (
  "errors"
  "io/fs"
  "path/filepath"
  "strings"
  "unsafe"

  "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"
  "golang.org/x/sys/windows"
)

type windowsProjectInputPath struct {
  found    bool
  missing  []string
  physical string
}

// projectInputPathKey resolves existing spelling through the filesystem and
// applies case folding to each segment according to the directory that owns
// that name. Windows case semantics are per directory, not per volume or OS.
func projectInputPathKey(location string) string {
  normalized := filepath.Clean(projectInputFilesystemPath(location))
  if !filepath.IsAbs(normalized) {
    return filepath.ToSlash(normalized)
  }
  volume := filepath.VolumeName(normalized)
  segments := splitWindowsProjectInputSegments(
    strings.TrimPrefix(normalized, volume),
  )
  current := windowsProjectInputVolumeRoot(volume)
  folded, missing := false, false
  for index, segment := range segments {
    if !missing {
      sensitive, err := queryProjectInputDirectoryCase(current)
      // A missing directory would be made in its parent and take the parent's
      // flag, so the parent's answer holds for it. Any other failure gives no
      // permission to merge spellings.
      if missing = projectInputDirectoryIsMissing(err); !missing {
        folded = err == nil && !sensitive
      }
    }
    if folded {
      segments[index] = strings.ToLower(segment)
    }
    current = filepath.Join(current, segment)
  }
  return windowsProjectInputKey(normalized, segments)
}

func resolveWindowsProjectInputPath(location string) windowsProjectInputPath {
  normalized := filepath.Clean(projectInputFilesystemPath(location))
  if !filepath.IsAbs(normalized) {
    return windowsProjectInputPath{physical: normalized}
  }
  probe := normalized
  missing := []string{}
  for {
    physical, err := physicalProjectInputPath(probe)
    if err == nil {
      return windowsProjectInputPath{
        found:    true,
        missing:  reverseWindowsProjectInputSegments(missing),
        physical: filepath.Clean(physical),
      }
    }
    parent := filepath.Dir(probe)
    if parent == probe {
      return windowsProjectInputPath{physical: normalized}
    }
    missing = append(missing, filepath.Base(probe))
    probe = parent
  }
}

func physicalProjectInputPath(location string) (string, error) {
  return finalpath.Of(location)
}

func projectInputPhysicalPathKey(location string) string {
  resolved := resolveWindowsProjectInputPath(location)
  volume := filepath.VolumeName(resolved.physical)
  segments := splitWindowsProjectInputSegments(
    strings.TrimPrefix(resolved.physical, volume),
  )
  if len(resolved.missing) != 0 {
    missing := append([]string{}, resolved.missing...)
    if !queryProjectInputDirectoryCaseSensitivity(resolved.physical) {
      for index := range missing {
        missing[index] = strings.ToLower(missing[index])
      }
    }
    segments = append(segments, missing...)
  }
  prefix := filepath.ToSlash(volume)
  if len(segments) == 0 {
    return prefix + "/"
  }
  return prefix + "/" + strings.Join(segments, "/")
}

func windowsProjectInputSegments(
  resolved windowsProjectInputPath,
) ([]string, []bool) {
  volume := filepath.VolumeName(resolved.physical)
  existing := splitWindowsProjectInputSegments(
    strings.TrimPrefix(resolved.physical, volume),
  )
  segments := append(append([]string{}, existing...), resolved.missing...)
  sensitivities := make([]bool, 0, len(segments))
  current := windowsProjectInputVolumeRoot(volume)
  for _, segment := range existing {
    sensitive, known := tryQueryProjectInputDirectoryCaseSensitivity(current)
    // Membership is invalidation routing, not permission to merge identities.
    // Unknown capability admits both case spellings so an event cannot be lost.
    sensitivities = append(sensitivities, known && sensitive)
    current = filepath.Join(current, segment)
  }
  if len(resolved.missing) != 0 {
    sensitive, known := tryQueryProjectInputDirectoryCaseSensitivity(resolved.physical)
    missingSensitivity := known && sensitive
    for range resolved.missing {
      sensitivities = append(sensitivities, missingSensitivity)
    }
  }
  return segments, sensitivities
}

func windowsProjectInputKey(location string, segments []string) string {
  volume := filepath.VolumeName(location)
  prefix := strings.ToLower(filepath.ToSlash(volume))
  if len(segments) == 0 {
    return prefix + "/"
  }
  return prefix + "/" + strings.Join(segments, "/")
}

func windowsProjectInputVolumeRoot(volume string) string {
  if strings.HasSuffix(volume, `\`) || strings.HasSuffix(volume, "/") {
    return volume
  }
  return volume + `\`
}

func splitWindowsProjectInputSegments(location string) []string {
  return strings.FieldsFunc(location, func(character rune) bool {
    return character == '/' || character == '\\'
  })
}

func reverseWindowsProjectInputSegments(segments []string) []string {
  reversed := make([]string, len(segments))
  for index := range segments {
    reversed[len(segments)-index-1] = segments[index]
  }
  return reversed
}

func queryProjectInputDirectoryCaseSensitivity(directory string) bool {
  sensitive, known := tryQueryProjectInputDirectoryCaseSensitivity(directory)
  // Unknown capability preserves distinctions in missing-suffix identity keys;
  // success is required to fold case. Invalidation glob routing uses a separate
  // conservative match policy in windowsProjectInputSegments.
  return !known || sensitive
}

func tryQueryProjectInputDirectoryCaseSensitivity(
  directory string,
) (bool, bool) {
  sensitive, err := queryProjectInputDirectoryCase(directory)
  return sensitive, err == nil
}

// projectInputDirectoryIsMissing reports whether err says that no directory of
// the name exists. Windows refuses the name of a pattern such as `**`, which
// can name none.
func projectInputDirectoryIsMissing(err error) bool {
  return errors.Is(err, fs.ErrNotExist) || errors.Is(err, windows.ERROR_INVALID_NAME)
}

// queryProjectInputDirectoryCase reports whether directory tells names apart by
// the case of their letters.
func queryProjectInputDirectoryCase(directory string) (bool, error) {
  pointer, err := windows.UTF16PtrFromString(directory)
  if err != nil {
    return false, err
  }
  handle, err := windows.CreateFile(
    pointer,
    windows.FILE_READ_ATTRIBUTES,
    windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
    nil,
    windows.OPEN_EXISTING,
    windows.FILE_FLAG_BACKUP_SEMANTICS,
    0,
  )
  if err != nil {
    return false, err
  }
  defer windows.CloseHandle(handle)

  var flags uint32
  if err := windows.GetFileInformationByHandleEx(
    handle,
    windows.FileCaseSensitiveInfo,
    (*byte)(unsafe.Pointer(&flags)),
    uint32(unsafe.Sizeof(flags)),
  ); err != nil {
    return false, err
  }
  return flags&windows.FILE_CS_FLAG_CASE_SENSITIVE_DIR != 0, nil
}
