package os

import (
  "internal/syscall/windows"
  "syscall"
  _ "unsafe"
)

const unitFolds = true

// unitIsWindowsDevice reports whether place is a Windows non-filesystem device
// (`\\.\NUL` or a named pipe `\\.\pipe\...`). Drive-letter device paths such as
// `\\.\C:\...` target real files and must remain guarded.
//
//go:linkname unitIsWindowsDevice
func unitIsWindowsDevice(place string) bool {
  return unitSame(place, `\\.\NUL`) ||
    (len(place) >= 9 && unitSame(place[:9], `\\.\pipe\`))
}

// unitPhysical returns the absolute path of a name as the system spells it, with
// every link in it followed and no short name, or nothing for a device, which
// keeps no file.
//
//go:linkname unitPhysical
func unitPhysical(_, name string, follow bool) string {
  place, err := syscall.FullPath(name)
  if err != nil {
    return name
  }
  if unitIsWindowsDevice(place) {
    return ""
  }
  if len(place) > 6 && unitBegins(place, `\\.\`) && place[5] == ':' {
    place = place[4:]
  }
  for links := 0; follow && links < 64; links++ {
    if spelled := unitSpelling(place); spelled != "" {
      return spelled
    }
    // A link to nothing still leads a new file to its target.
    buffer := make([]byte, 4*syscall.MAX_LONG_PATH)
    size, err := syscall.Readlink(place, buffer)
    if err != nil {
      break
    }
    target := string(buffer[:size])
    if size > 0 && !IsPathSeparator(target[0]) && (size == 1 || target[1] != ':') {
      target = place[:unitParent(place)] + `\` + target
    }
    if place, err = syscall.FullPath(target); err != nil {
      return target
    }
  }
  for end := unitParent(place); end > 0; end = unitParent(place[:end]) {
    if spelled := unitSpelling(place[:end] + `\`); spelled != "" {
      if IsPathSeparator(spelled[len(spelled)-1]) {
        spelled = spelled[:len(spelled)-1]
      }
      return spelled + place[end:]
    }
  }
  return place
}

// unitParent returns the length of the folder that holds a path.
//
//go:linkname unitParent
func unitParent(place string) int {
  end := len(place) - 1
  for end > 0 && !IsPathSeparator(place[end]) {
    end--
  }
  return max(end, 0)
}

// unitSpelling returns the path of what exists at a place, or nothing.
//
//go:linkname unitSpelling
func unitSpelling(place string) string {
  if len(place) > 1 && place[1] == ':' {
    place = `\\?\` + place
  }
  pointer, err := syscall.UTF16PtrFromString(place)
  if err != nil {
    return ""
  }
  handle, err := syscall.CreateFile(pointer, 0,
    syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|syscall.FILE_SHARE_DELETE,
    nil, syscall.OPEN_EXISTING, syscall.FILE_FLAG_BACKUP_SEMANTICS, 0)
  if err != nil {
    return ""
  }
  buffer := make([]uint16, syscall.MAX_LONG_PATH)
  var size uint32
  for {
    size, err = windows.GetFinalPathNameByHandle(handle, &buffer[0], uint32(len(buffer)), 0)
    if err != nil {
      syscall.CloseHandle(handle)
      return ""
    }
    if size < uint32(len(buffer)) {
      break
    }
    if size > 1<<16 {
      syscall.CloseHandle(handle)
      return ""
    }
    buffer = make([]uint16, size+1)
  }
  syscall.CloseHandle(handle)
  spelled := syscall.UTF16ToString(buffer[:size])
  if len(spelled) > 6 && unitBegins(spelled, `\\?\`) && spelled[5] == ':' {
    return spelled[4:]
  }
  return spelled
}
