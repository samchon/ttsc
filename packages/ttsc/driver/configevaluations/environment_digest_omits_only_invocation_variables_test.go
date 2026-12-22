package configevaluations

import "testing"

// TestEnvironmentDigestOmitsOnlyInvocationVariables verifies which variables
// tell two environments apart on each platform.
//
// A transform host sets the temporary directory for every request. Were it
// compared, no evaluation would ever stand; were another variable left out, a
// config that reads it would keep an old value.
//
//  1. Digest one environment and one changed copy of it.
//  2. Require equal digests only where the invocation's own variables differ.
//
// @evidence contracts/testing.md#behavioral-verification The digest the store compares is taken of authored environments.
// @evidence contracts/testing.md#independent-expectations Each row writes out whether the two environments mean the same.
// @evidence contracts/testing.md#distinguishing-cases A changed, an added and a removed variable differ, the invocation's names and the order do not, and one lower-case name is private on Windows alone.
// @evidence contracts/testing.md#execution-ownership The unit passes environments and platforms as values and reads neither.
func TestEnvironmentDigestOmitsOnlyInvocationVariables(t *testing.T) {
  base := []string{"MODE=a", "TTSC_NODE_BINARY=/node", "TMPDIR=/one"}
  for _, row := range []struct {
    name, goos string
    other      []string
    same       bool
  }{
    {"another order", "linux", []string{"TMPDIR=/one", "TTSC_NODE_BINARY=/node", "MODE=a"}, true},
    {"every invocation variable", "linux", append([]string{"TEMP=t", "TMP=t", "TTSC_COMPILATION_SNAPSHOT=s", "TTSC_COMPILATION_SNAPSHOT_PUBLISH=0", "TTSC_LINKED_PLUGINS_JSON=[]", "TTSC_SEMANTIC_CONFIG_PATH=c"}, base[:2]...), true},
    {"a changed value", "linux", []string{"MODE=b", "TTSC_NODE_BINARY=/node"}, false},
    {"an added variable", "linux", append([]string{"NEW="}, base...), false},
    {"a removed variable", "linux", base[1:], false},
    {"another runtime", "linux", []string{"MODE=a", "TTSC_NODE_BINARY=/other"}, false},
    {"a lower-case name on Windows", "windows", append([]string{"temp=t"}, base...), true},
    {"a lower-case name elsewhere", "linux", append([]string{"temp=t"}, base...), false},
  } {
    if same := environmentDigest(base, row.goos) == environmentDigest(row.other, row.goos); same != row.same {
      t.Errorf("%s: equal=%t, want %t", row.name, same, row.same)
    }
  }
}
