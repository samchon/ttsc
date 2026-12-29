package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestPreambleTracksIntermediateLinks verifies that a member between two
// recorded names can require preamble revalidation (#3228).
//
//  1. Report a preamble input reached through two links.
//  2. Reroute the first link to the same target through a different member.
//  3. Replace that member and ask about its name alone.
//
// @evidence contracts/testing.md#behavioral-verification A real plugin context records the digest and destination before the candidate filter and replay run.
// @evidence contracts/testing.md#independent-expectations The link chain dictates the member that can change the answer. The old member and an unrelated name cannot.
// @evidence contracts/testing.md#distinguishing-cases Neither reported endpoint names the middle link. Equivalent replay must renew the route even when the input bytes stay equal.
// @evidence contracts/testing.md#execution-ownership A temporary tree uses native file links or Windows directory junctions without starting a host.
func TestPreambleTracksIntermediateLinks(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  input, member, next := filepath.Join(root, "banner.txt"), filepath.Join(root, "member.ts"), filepath.Join(root, "next.ts")
  target, other := filepath.Join(root, "data"), filepath.Join(root, "other")
  sum := sha256.Sum256(nil)
  hash := hex.EncodeToString(sum[:])
  for _, path := range []string{target, other} {
    if runtime.GOOS == "windows" {
      err = os.Mkdir(path, 0o755)
      hash = configevaluations.DirectoryDigest
    } else {
      err = os.WriteFile(path, nil, 0o644)
    }
    if err != nil {
      t.Fatal(err)
    }
  }
  link := func(name, destination string) {
    t.Helper()
    if runtime.GOOS == "windows" {
      err = windowsjunction.Create(name, destination)
    } else {
      err = os.Symlink(destination, name)
    }
    if err != nil {
      t.Fatal(err)
    }
  }
  link(member, target)
  link(next, target)
  link(input, member)
  program := &Program{plugins: linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}}
  ctx := program.plugins.contextAt(0, PluginEntry{})
  ctx.ReportHostInputHash(input, &hash)
  ctx.ReportHostInputRealpath(input, &target)
  if program.PreambleReads("unrelated.ts") || !program.PreambleReads(member) {
    t.Error("missed intermediate preamble link")
  }
  if err := os.Remove(input); err != nil {
    t.Fatal(err)
  }
  link(input, next)
  if !program.PreambleIsCurrent() || program.PreambleReads(member) || !program.PreambleReads(next) {
    t.Error("did not refresh the equal input's route")
  }
  if err := os.Remove(next); err != nil {
    t.Fatal(err)
  }
  link(next, other)
  if !program.PreambleReads(next) || program.PreambleIsCurrent() {
    t.Error("kept the preamble after an intermediate link moved")
  }
}
