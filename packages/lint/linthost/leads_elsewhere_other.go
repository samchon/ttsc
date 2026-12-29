//go:build !windows

package linthost

import "os"

// leadsElsewhere reports whether the last name of path is a link.
// pathidentity.Location keeps the spelling of any other name here, whatever its
// letter case.
func leadsElsewhere(path string) bool {
  _, err := os.Readlink(path)
  return err == nil
}
