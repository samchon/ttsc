package pathidentity

import (
  "errors"
  "io/fs"
  "strings"
  "unsafe"

  "github.com/microsoft/typescript-go/shim/tspath"
  "golang.org/x/sys/windows"

  "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"
)

// Physical returns the path of the existing file or folder that path opens,
// without links and in the spelling of the disk. It is finalpath.Of here.
//
// @evidence contracts/common.md#principled-implementation Windows answers for the opened object, which also resolves junctions and short names that filepath.EvalSymlinks can leave.
// @evidence contracts/common.md#clear-and-simple-design The package that owns the native call answers, and this name lets shared code ask on every system.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A path that cannot be opened is an error and never its own spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states the answer and where its rules for drives stand.
// @evidence contracts/portability.md#os-neutral-implementation The file of each system selects its resolver under one signature.
// @evidence contracts/performance.md#efficient-algorithms A local path costs one open.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A link can move, so each call observes the current state.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources finalpath closes its handles, and nothing is retained.
func Physical(path string) (string, error) {
  return finalpath.Of(path)
}

// Plain returns path with the separators of Windows and without the prefix of an
// extended path, `\\?\C:\...` or `\\?\UNC\server\share`, which names the same
// file. A path of another kind keeps its prefix.
//
// @evidence contracts/common.md#principled-implementation Only the two prefixes that Windows documents as another spelling of a drive and of a share are removed.
// @evidence contracts/common.md#clear-and-simple-design Every key and every resolution begins with this one spelling.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A device path and an unknown prefix are not guessed at.
// @evidence contracts/common.md#meaningful-documentation The comment shows both prefixes and the fate of others.
// @evidence contracts/portability.md#os-neutral-implementation The prefixes exist on Windows alone. The file of the other systems returns the path.
// @evidence contracts/performance.md#efficient-algorithms One scan of the text and no file system query.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The conversion costs less than a lookup of its answer.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Plain(path string) string {
  const share, extended = `\\?\UNC\`, `\\?\`
  native := strings.ReplaceAll(path, "/", `\`)
  if len(native) >= len(share) && strings.EqualFold(native[:len(share)], share) {
    return `\\` + native[len(share):]
  }
  if drive, found := strings.CutPrefix(native, extended); found &&
    len(drive) >= 3 && tspath.IsVolumeCharacter(drive[0]) && drive[1:3] == `:\` {
    return drive
  }
  return native
}

// folderCase asks for the flag of folder. Windows holds it for each folder, not
// for a volume or the system.
var folderCase = func(folder string) LetterCase {
  sensitive, err := isCaseSensitive(folder)
  switch {
  // Windows refuses the name of a pattern such as `**`, which can name no folder.
  case errors.Is(err, fs.ErrNotExist), errors.Is(err, windows.ERROR_INVALID_NAME):
    return CaseMissing
  case err != nil:
    return CaseUnknown
  case sensitive:
    return CaseTold
  default:
    return CaseIgnored
  }
}

func isCaseSensitive(folder string) (bool, error) {
  name, err := windows.UTF16PtrFromString(folder)
  if err != nil {
    return false, err
  }
  handle, err := windows.CreateFile(
    name,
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
  err = windows.GetFileInformationByHandleEx(handle, windows.FileCaseSensitiveInfo, (*byte)(unsafe.Pointer(&flags)), uint32(unsafe.Sizeof(flags)))
  return flags&windows.FILE_CS_FLAG_CASE_SENSITIVE_DIR != 0, err
}
