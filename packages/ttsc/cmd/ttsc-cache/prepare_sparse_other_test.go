//go:build !windows

package main

import "os"

// Extend the empty fixture without writing its logical bytes.
func sizeSparsePack(file *os.File, size int64) error {
  return file.Truncate(size)
}
