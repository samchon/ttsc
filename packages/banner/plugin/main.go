// Native sidecar entrypoint for `@ttsc/banner`.
package main

import (
  "os"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// main runs this standalone plugin and exits with its command status. The
// linked registration remains in init. ttsc compiles this program on the machine
// of the user, and nothing stamps a version, so it names none.
//
// These review grounds cover this private operation and its actual callees.
// Go Evidence does not admit private declaration acknowledgment tags.
//
// Common: Principled implementation: The package identity, argv without the executable name and the process writers reach the shared command owner, and os.Exit propagates its status.
// Common: Clear and simple design: One statement binds the process. utility.RunCommandWithIO owns command semantics, and the sibling init import owns registration.
// Common: Prohibited implementation shortcuts: The process uses the real command return status without rewriting failures or bypassing package registration.
// Common: Meaningful documentation: The native comment names the exit status and the unchanged linked registration separately from these native review grounds.
// Portability: OS-neutral implementation: Go's os package supplies native argv, streams and process exit semantics without a shell or path reconstruction.
func main() {
  os.Exit(utility.RunCommandWithIO("@ttsc/banner", "", os.Args[1:], os.Stdout, os.Stderr))
}
