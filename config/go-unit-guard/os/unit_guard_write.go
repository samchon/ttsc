package os

import (
  "syscall"
  _ "unsafe"
)

// unitWrites refuses to change a name outside of the one folder this test binary
// may write in. config/go-unit-exec.mjs creates that folder and names it by its
// physical path. follow says that the change goes to the target of a link and not
// to the link.
//
//go:linkname unitWrites
func unitWrites(op, name string, follow bool) error {
  if name == "" {
    return nil
  }
  folder, _ := syscall.Getenv("TTSC_GO_UNIT_FOLDER")
  place := unitPhysical(folder, name, follow)
  if place == "" {
    return nil
  }
  if size := len(folder); size != 0 && len(place) >= size && unitSame(place[:size], folder) &&
    (len(place) == size || IsPathSeparator(place[size])) {
    return nil
  }
  unitRecord("writes outside of its temporary folder: " + op + " " + place)
  return syscall.EPERM
}

//go:linkname unitSame
func unitSame(left, right string) bool {
  if len(left) != len(right) {
    return false
  }
  for index := range len(left) {
    if unitFold(left[index]) != unitFold(right[index]) {
      return false
    }
  }
  return true
}

// unitFold ignores case where the usual file system of the platform does.
//
//go:linkname unitFold
func unitFold(letter byte) byte {
  if unitFolds && 'A' <= letter && letter <= 'Z' {
    return letter + 'a' - 'A'
  }
  return letter
}
