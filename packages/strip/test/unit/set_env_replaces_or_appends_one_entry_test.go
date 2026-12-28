package strip_test

import (
  "slices"
  "testing"
)

// TestSetEnvReplacesOrAppendsOneEntry verifies the environment of the config
// loader keeps one value per name.
//
// A loader started with two NODE_PATH entries sees the first or the last one,
// depending on the system, so the packages of a config would be found on some
// systems only.
//
//  1. Set a name that is present, and expect its entry replaced in place.
//  2. Set a name that is absent, beside a longer name with the same start, and expect one new entry.
//
// @evidence contracts/testing.md#behavioral-verification The driver's helper changes literal environment lists, which are compared whole.
// @evidence contracts/testing.md#independent-expectations An environment entry is a name, an equals sign and a value, so each expected list is written by hand.
// @evidence contracts/testing.md#distinguishing-cases A present name and an absent one differ, and NODE_PATH_EXTRA shares only a prefix with the name that is set.
// @evidence contracts/testing.md#execution-ownership The case calls one function over slices in the Go test process.
func TestSetEnvReplacesOrAppendsOneEntry(t *testing.T) {
  for _, scenario := range []struct{ before, after []string }{
    {[]string{"A=1", "NODE_PATH=old", "B=2"}, []string{"A=1", "NODE_PATH=new", "B=2"}},
    {[]string{"A=1", "NODE_PATH_EXTRA=old"}, []string{"A=1", "NODE_PATH_EXTRA=old", "NODE_PATH=new"}},
    {nil, []string{"NODE_PATH=new"}},
  } {
    if got := stripSetEnv(slices.Clone(scenario.before), "NODE_PATH", "new"); !slices.Equal(got, scenario.after) {
      t.Errorf("%q became %q, want %q", scenario.before, got, scenario.after)
    }
  }
}
