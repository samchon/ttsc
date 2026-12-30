package compileserve

import (
  "bytes"
  "path/filepath"
  "runtime/debug"
  "strings"
  "testing"
)

// TestRunServesOnlyTheInstalledCompiler verifies the host answers for the
// compiler whose commit it was linked with and for no other one.
//
//  1. Compare the module record of a build with the commit a package declares.
//  2. Start the command with too few arguments, with a relative executable and
//     for a commit that nobody linked.
//
// @evidence contracts/testing.md#behavioral-verification The comparison and the command's own argument checks are called as Run calls them.
// @evidence contracts/testing.md#independent-expectations Go's module reference defines the twelve digits a pseudo-version ends with.
// @evidence contracts/testing.md#distinguishing-cases The same commit, another one, a replaced module, a release version, no module and no record.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literal records; no process starts.
func TestRunServesOnlyTheInstalledCompiler(t *testing.T) {
  const commit = "715a8bf8d11b6ffac48be74167ea8caefa09e7a7"
  record := func(modules ...*debug.Module) *debug.BuildInfo { return &debug.BuildInfo{Deps: modules} }
  linked := &debug.Module{Path: compilerModule, Version: "v0.0.0-20261217180605-715a8bf8d11b"}
  for _, c := range []struct {
    name   string
    build  *debug.BuildInfo
    commit string
    want   bool
  }{
    {"the same", record(&debug.Module{Path: "example.com/other", Version: "v1.0.0"}, linked), commit, true},
    {"another", record(linked), "815a8bf8d11b6ffac48be74167ea8caefa09e7a7", false},
    {"undeclared", record(linked), "", false},
    {"replaced", record(&debug.Module{Path: linked.Path, Version: linked.Version, Replace: linked}), commit, false},
    {"a release", record(&debug.Module{Path: compilerModule, Version: "v7.1.2"}), "v7.1.2", false},
    {"not linked", record(), commit, false},
    {"no record", nil, commit, false},
  } {
    if got := holdsCompiler(c.build, c.commit); got != c.want {
      t.Errorf("%s: %v, want %v", c.name, got, c.want)
    }
  }
  for _, args := range [][]string{{}, {"/tsc", "7.1.2", commit}, {"tsc", "7.1.2", commit, "-p"}} {
    var out, stderr bytes.Buffer
    if code := Run(args, strings.NewReader("{}\n"), &out, &stderr); code != 2 || out.Len() != 0 || stderr.Len() == 0 {
      t.Errorf("%v: %d %q %q", args, code, out.String(), stderr.String())
    }
  }
  // This build was linked with a real commit, so no compile starts for zeros.
  var out, stderr bytes.Buffer
  foreign := []string{filepath.Join(t.TempDir(), "tsc"), "7.1.2", strings.Repeat("0", 40), "-p"}
  if code := Run(foreign, strings.NewReader("{}\n"), &out, &stderr); code != 0 || !strings.Contains(out.String(), `"declined":true`) || stderr.Len() != 0 {
    t.Errorf("another compiler: %d %q %q", code, out.String(), stderr.String())
  }
}
