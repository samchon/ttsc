package childprocess

import "testing"

// TestScriptsRunInTheLaunchersNode verifies which Node.js a native host starts.
//
//  1. Name a runtime as the launcher does, and require it unchanged.
//  2. Take the name away, and require the command of the search path.
//
// @evidence contracts/testing.md#behavioral-verification NodeBinary reads the variable that the launcher sets for its hosts.
// @evidence contracts/testing.md#independent-expectations The path is an authored literal, and node is the command that Node.js installs.
// @evidence contracts/testing.md#distinguishing-cases A path with a space stands beside an empty variable, which counts as absent.
// @evidence contracts/testing.md#execution-ownership The test sets the variable for itself through t.Setenv and starts no process.
func TestScriptsRunInTheLaunchersNode(t *testing.T) {
  for value, want := range map[string]string{"/opt/node 24/node": "/opt/node 24/node", "": "node"} {
    t.Setenv("TTSC_NODE_BINARY", value)
    if got := NodeBinary(); got != want {
      t.Errorf("with %q a script runs in %q, want %q", value, got, want)
    }
  }
}
