package pathidentity

import (
  "errors"
  "strings"
  "unsafe"

  "github.com/microsoft/typescript-go/shim/tspath"
  "golang.org/x/sys/windows"

  "github.com/samchon/ttsc/packages/ttsc/driver/finalpath"
)

func physicalPath(path string) (string, error) {
  return finalpath.Of(path)
}

func plainPath(path string) string {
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
  // Windows refuses the name of a pattern such as `**`, which can name no folder,
  // and a regular file is no folder either.
  case namesNothing(err), errors.Is(err, windows.ERROR_INVALID_NAME), errors.Is(err, windows.ERROR_DIRECTORY):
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
  var info windows.ByHandleFileInformation
  if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
    return false, err
  }
  if info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
    return false, windows.ERROR_DIRECTORY
  }
  var flags uint32
  err = windows.GetFileInformationByHandleEx(handle, windows.FileCaseSensitiveInfo, (*byte)(unsafe.Pointer(&flags)), uint32(unsafe.Sizeof(flags)))
  return flags&windows.FILE_CS_FLAG_CASE_SENSITIVE_DIR != 0, err
}
