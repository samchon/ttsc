package finalpath

import (
  "path/filepath"
  "strings"

  "golang.org/x/sys/windows"
)

// Of returns the path of the existing file or directory that path opens, with
// every link, junction and 8.3 name resolved and each name spelled as the disk
// stores it. filepath.EvalSymlinks can leave a path below a junction unresolved.
//
// A file reached through a drive keeps that drive, even one mapped to a network
// share. A path that names the share itself is answered by the share. An
// extended-length path is answered in its ordinary form.
//
// @evidence contracts/common.md#principled-implementation The system answers for the opened object, and for each folder whose share could hold it, so no drive table or share name is assumed.
// @evidence contracts/common.md#clear-and-simple-design One lookup serves every native owner of a physical path, which had four copies of the call.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed open is an error and never the spelling that was asked. Only the name of a share changes, and a network path stays one for the compiler to refuse.
// @evidence contracts/common.md#meaningful-documentation The prose states what is resolved, which name a mapped drive keeps and what extended paths answer.
// @evidence contracts/portability.md#os-neutral-implementation This Windows file owns the native call. Callers select it from their own Windows files.
// @evidence contracts/performance.md#efficient-algorithms A local path costs one open. A mapped drive costs one more, of its root, and a link to a share one for each folder down to it.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A link can move and a drive can be mapped anew, so each call observes the current state.
// @evidence contracts/performance.md#bound-retention-and-release-resources Each handle closes before its lookup returns, and nothing is retained.
func Of(path string) (string, error) {
  return lookup(path, open)
}

// OfHandle is Of(path) for a caller that already opened path as handle.
//
// @evidence contracts/common.md#principled-implementation The answer belongs to the opened object, so a path that moves after the open cannot change it.
// @evidence contracts/common.md#clear-and-simple-design The caller's handle replaces only the open of path itself.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed query is an error and never the spelling that was asked.
// @evidence contracts/common.md#meaningful-documentation The sentence states the relation to Of and who opened the handle.
// @evidence contracts/portability.md#os-neutral-implementation This Windows file owns the native call and its handle type.
// @evidence contracts/performance.md#efficient-algorithms A local object costs one query and no open.
// @evidence contracts/performance.md#reuse-equivalent-work The query uses the handle that the caller already holds.
// @evidence contracts/performance.md#bound-retention-and-release-resources The caller keeps ownership of handle. Handles of folders above it close before return.
func OfHandle(handle windows.Handle, path string) (string, error) {
  physical, err := query(handle)
  if err != nil {
    return "", err
  }
  return keepDrive(path, physical, open), nil
}

// Share returns the name that Windows gives physical, a path without links such
// as Of returns. It differs on a mapped network drive only, where Windows
// names the share. Node's fs.realpathSync.native answers so, and with it every
// record of a plugin's inputs. Compare the result with such a record, and open
// or publish the path itself.
//
// @evidence contracts/common.md#principled-implementation The system answers which share the drive stands for, and the rest of a path without links is the same under both names.
// @evidence contracts/common.md#clear-and-simple-design One lookup of the root and one join reverse the name that Of keeps.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A drive that cannot be asked leaves the path as it is, so no share is guessed.
// @evidence contracts/common.md#meaningful-documentation The prose states whose record uses this name and where it may be used.
// @evidence contracts/portability.md#os-neutral-implementation This Windows file owns the native call. Other systems have no such name.
// @evidence contracts/performance.md#efficient-algorithms The type of the drive is asked without opening it. Only a mapped drive costs one open, of its root.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A drive can be mapped anew, so each call observes the current state.
// @evidence contracts/performance.md#bound-retention-and-release-resources The handle closes before return, and nothing is retained.
func Share(physical string) string {
  return shareName(physical, isMappedDrive, open)
}

func isMappedDrive(root string) bool {
  pointer, err := windows.UTF16PtrFromString(root)
  return err == nil && windows.GetDriveType(pointer) == windows.DRIVE_REMOTE
}

func open(path string) (string, error) {
  pointer, err := windows.UTF16PtrFromString(path)
  if err != nil {
    return "", err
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
    return "", err
  }
  defer windows.CloseHandle(handle)
  return query(handle)
}

func query(handle windows.Handle) (string, error) {
  buffer := make([]uint16, windows.MAX_PATH)
  for {
    length, err := windows.GetFinalPathNameByHandle(handle, &buffer[0], uint32(len(buffer)), 0)
    if err != nil {
      return "", err
    }
    if length < uint32(len(buffer)) {
      resolved := windows.UTF16ToString(buffer[:length])
      if share, network := strings.CutPrefix(resolved, `\\?\UNC\`); network {
        resolved = `\\` + share
      } else if rest := strings.TrimPrefix(resolved, `\\?\`); filepath.VolumeName(rest) != "" {
        resolved = rest
      }
      return filepath.Clean(resolved), nil
    }
    buffer = make([]uint16, length+1)
  }
}
