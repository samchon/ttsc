package windows

import "unsafe"

// unitChanges holds the rights of a handle that can change what it names. The
// last one, which has no name here, removes what a folder holds.
const unitChanges = GENERIC_WRITE | GENERIC_ALL | MAXIMUM_ALLOWED | DELETE | WRITE_DAC | WRITE_OWNER |
  FILE_WRITE_DATA | FILE_APPEND_DATA | FILE_WRITE_EA | FILE_WRITE_ATTRIBUTES | 0x40

// unitOpens refuses to open a name outside of the temporary folder for a change.
//
//go:linkname unitOpens
func unitOpens(name *uint16, access, mode, attributes uint32) error {
  if access&unitChanges == 0 && mode == OPEN_EXISTING && attributes&FILE_FLAG_DELETE_ON_CLOSE == 0 {
    return nil
  }
  return unitWrites("open", UTF16PtrToString(name), attributes&FILE_FLAG_OPEN_REPARSE_POINT == 0)
}

// unitOpensNative is unitOpens for the names of the native interface.
//
//go:linkname unitOpensNative
func unitOpensNative(object *OBJECT_ATTRIBUTES, access, mode, options uint32) error {
  if access&unitChanges == 0 && mode == FILE_OPEN && options&FILE_DELETE_ON_CLOSE == 0 {
    return nil
  }
  return unitWrites("open", unitPlace(object.RootDirectory, object.ObjectName.String()), options&FILE_OPEN_REPARSE_POINT == 0)
}

// unitRenames refuses the new name or the second name that a handle gives its
// file. The handle itself was opened for a change.
//
//go:linkname unitRenames
func unitRenames(class uint32, buffer *byte) error {
  if class != FileRenameInfo && class != FileRenameInfoEx {
    return nil
  }
  target := (*struct {
    flags  uint32
    folder Handle
    size   uint32
    name   [1]uint16
  })(unsafe.Pointer(buffer))
  name := UTF16ToString(unsafe.Slice(&target.name[0], target.size/2))
  return unitWrites("rename", unitPlace(target.folder, name), false)
}

// unitPlace returns the path of a native name, which starts at an open folder or
// at the root of the system's names.
//
//go:linkname unitPlace
func unitPlace(folder Handle, name string) string {
  if folder == 0 {
    if len(name) > 4 && name[:4] == `\??\` {
      return name[4:]
    }
    return name
  }
  buffer := make([]uint16, MAX_LONG_PATH)
  for {
    size, err := GetFinalPathNameByHandle(folder, &buffer[0], uint32(len(buffer)), 0)
    if err != nil {
      return name
    }
    if size < uint32(len(buffer)) {
      return UTF16ToString(buffer[:size]) + `\` + name
    }
    if size > 1<<16 {
      return name
    }
    buffer = make([]uint16, size+1)
  }
}

// unitRuns refuses a program by its path, or by its command line without one.
//
//go:linkname unitRuns
func unitRuns(program, command *uint16) error {
  if program == nil {
    program = command
  }
  return unitStarts(UTF16PtrToString(program))
}

// unitLimit returns the limit that a wait gets instead of its own one, in
// milliseconds, and the moment that names the wait.
//
//go:linkname unitLimit
func unitLimit(limit uint32) (uint32, int64) {
  if limit == INFINITE {
    return limit, 0
  }
  held := unitHold(0, int64(limit)*1_000_000)
  return uint32(held / 1_000_000), held
}
