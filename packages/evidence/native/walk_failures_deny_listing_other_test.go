//go:build !windows

package evidence

import "os"

// denyListing drops every permission bit of a directory and returns the
// operation that gives them back.
func denyListing(directory string) (func() error, error) {
  if err := os.Chmod(directory, 0); err != nil {
    return nil, err
  }
  return func() error { return os.Chmod(directory, 0o755) }, nil
}
