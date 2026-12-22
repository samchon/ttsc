//go:build !js

// Native entry of the playground compiler. `go run ./cmd/playground <plugin>
// <command> ...` runs a plugin on a project on disk, without a browser.
package main

import (
  "context"
  "fmt"
  "os"

  "github.com/samchon/ttsc/packages/wasm/host"
)

func main() {
  if len(os.Args) > 2 {
    for _, plugin := range playgroundPlugins() {
      if plugin.Name() == os.Args[1] {
        result := host.InvokePlugin(context.Background(), plugin, os.Args[2], os.Args[3:])
        fmt.Fprint(os.Stdout, result.Stdout)
        fmt.Fprint(os.Stderr, result.Stderr)
        os.Exit(result.Code)
      }
    }
  }
  fmt.Fprintln(os.Stderr, "playground: pass `<plugin> <command> [args...]`; build with GOOS=js GOARCH=wasm for the browser")
  os.Exit(2)
}
