//go:build js && wasm

// Browser entry for the ttsc.dev playground wasm. Binds globalThis.ttscPlayground
// with the base ttsc endpoints plus the lint and typia plugins.
//
// The Worker of `@ttsc/playground` boots this wasm, transforms the user's source
// with typia, builds the result, and lints the source.
package main

import (
  "github.com/samchon/ttsc/packages/wasm/host"
)

func main() {
  host.Expose("ttscPlayground", host.Config{Plugins: playgroundPlugins()})
}
