//go:build !js

package host_test

import (
  "testing"

  "github.com/samchon/ttsc/packages/wasm/host"
)

// TestExposeReturnsOutsideABrowser verifies that a native build of a wasm entry
// ends, although the wasm build never returns from Expose.
//
//  1. Expose a configuration that the wasm build refuses.
//  2. Require that the call comes back.
//
// @evidence contracts/testing.md#behavioral-verification Calls Expose and reaches the next statement, so a native alternative that waits, panics or validates fails.
// @evidence contracts/testing.md#independent-expectations Expose documents a native alternative that does nothing.
// @evidence contracts/testing.md#distinguishing-cases The duplicate plugin name separates doing nothing from installing; TestBindingInstallsOneAPIAndSignalsItsPage owns the refusal in a browser.
// @evidence contracts/testing.md#execution-ownership One call in the native test process.
func TestExposeReturnsOutsideABrowser(t *testing.T) {
  twin := invocationPlugin{name: "twin"}
  host.Expose("ttsc", host.Config{Plugins: []host.Plugin{twin, twin}})
}
