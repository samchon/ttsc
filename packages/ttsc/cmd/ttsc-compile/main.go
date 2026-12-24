// The compile host shipped by the per-OS `@ttsc/{os}-{arch}` packages.
//
// It answers a watch's compiler runs from a Program that stays loaded, so it
// links TypeScript-Go. The platform helper must not: its processes rest beside
// a watch, and every package a program links is initialized in each of them
// (samchon/ttsc#2902).
package main

import (
  "os"

  "github.com/samchon/ttsc/packages/ttsc/internal/compileserve"
)

func main() {
  os.Exit(compileserve.Run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}
