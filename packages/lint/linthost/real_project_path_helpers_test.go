package linthost

import "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"

// realProjectPath returns the physical spelling under which the host files a
// path of a unit. A temporary folder can lie behind a link, as on macOS, or have
// a short name, as on Windows. The rule itself has its units in pathidentity.
func realProjectPath(path string) string {
  return pathidentity.Location(path)
}
