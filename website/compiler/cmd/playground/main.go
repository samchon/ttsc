//go:build !js

// Native entry of the playground compiler. `go run ./cmd/playground <plugin>
// <command> ...` runs a plugin on a project on disk, without a browser.
package main

import (
  "context"
  "fmt"
  "io"
  "os"

  "github.com/samchon/ttsc/packages/wasm/host"
)

func main() {
  os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run answers one command line and returns the status of the process.
func run(args []string, stdout, stderr io.Writer) int {
  if len(args) > 1 {
    for _, plugin := range playgroundPlugins() {
      if plugin.Name() == args[0] {
        result := host.InvokePlugin(context.Background(), plugin, args[1], args[2:])
        fmt.Fprint(stdout, result.Stdout)
        fmt.Fprint(stderr, result.Stderr)
        return result.Code
      }
    }
  }
  fmt.Fprintln(stderr, "playground: pass `<plugin> <command> [args...]`; build with GOOS=js GOARCH=wasm for the browser")
  return 2
}
