package hostcommand

import (
  "flag"
  "io"
  "slices"
  "testing"
)

// TestAHostReceivesTheArgumentsThatItCanParse verifies which arguments of the
// launcher reach the parser of a native host.
//
// An unknown option ends the host with a usage error, and one that is dropped
// or cut by mistake is ignored in silence. An option behind -- took effect in
// one host and not in the others (samchon/ttsc#4005).
//
//  1. Filter each argument list for a command with options of its own.
//  2. Require the exact arguments that are left, and that the command parses them
//     to the authored values.
//
// @evidence contracts/testing.md#behavioral-verification The filter that every native host applies runs on each list, and a real flag set parses its result.
// @evidence contracts/testing.md#independent-expectations The remaining list and the parsed values of each row are authored literals.
// @evidence contracts/testing.md#distinguishing-cases Public, own and unknown options differ in their value behind =, in the next argument and before another option, with one dash and with two, before and behind the end of the options.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over literal arguments. No project is loaded and no process starts.
func TestAHostReceivesTheArgumentsThatItCanParse(t *testing.T) {
  public := map[string]bool{"cwd": true, "noemit": false, "outdir": true}
  const forwarded = `--own-path=["--strict","--target","es2020"]`
  for _, row := range []struct {
    name       string
    args, want []string
    cwd, own   string
    noEmit     bool
  }{
    {"public options", []string{"--cwd", "/a", "--noEmit", "x.ts"}, []string{"--cwd", "/a", "--noEmit", "x.ts"}, "/a", "", true},
    {"a value behind =", []string{"--cwd=/a", forwarded}, []string{"--cwd=/a", forwarded}, "/a", `["--strict","--target","es2020"]`, false},
    {"a value that looks like an option", []string{"--own-path", "--strict", "--noEmit"}, []string{"--own-path", "--strict", "--noEmit"}, "", "--strict", true},
    {"an own option without a value", []string{"--own-switch", "--strict", "b", "--cwd=/a"}, []string{"--own-switch", "--cwd=/a"}, "/a", "", false},
    {"an unknown option and its value", []string{"--strict", "true", "--noEmit"}, []string{"--noEmit"}, "", "", true},
    {"an unknown option before another", []string{"--strict", "--noEmit"}, []string{"--noEmit"}, "", "", true},
    {"an unknown option with =", []string{"--target=ES2022", "x.ts"}, []string{"x.ts"}, "", "", false},
    {"an unknown option at the end", []string{"--noEmit", "--strict"}, []string{"--noEmit"}, "", "", true},
    {"one dash", []string{"-t", "es2022", "-cwd", "/a", "-noEmit"}, []string{"-cwd", "/a", "-noEmit"}, "/a", "", true},
    {"an unknown option in other letters", []string{"--cwd=/a", "--sTrIcT", "true"}, []string{"--cwd=/a"}, "/a", "", false},
    {"the end of the options", []string{"--cwd=/a", "--", "--noEmit", "--strict", "x.ts"}, []string{"--cwd=/a", "--", "--noEmit", "--strict", "x.ts"}, "/a", "", false},
    {"an unknown option before the end", []string{"--strict", "--", "--noEmit"}, []string{"--", "--noEmit"}, "", "", false},
    {"a dash alone", []string{"-", "--strict"}, []string{"-"}, "", "", false},
    {"nothing", nil, nil, "", "", false},
  } {
    command := flag.NewFlagSet(row.name, flag.ContinueOnError)
    command.SetOutput(io.Discard)
    cwd := command.String("cwd", "", "")
    noEmit := command.Bool("noEmit", false, "")
    own := command.String("own-path", "", "")
    command.Bool("own-switch", false, "")
    got := Filter(row.args, public, command)
    if !slices.Equal(got, row.want) {
      t.Errorf("%s: %q leaves %q, want %q", row.name, row.args, got, row.want)
      continue
    }
    if err := command.Parse(got); err != nil || *cwd != row.cwd || *own != row.own || *noEmit != row.noEmit {
      t.Errorf("%s: cwd %q, own path %q, noEmit %v, %v; want %q, %q, %v", row.name, *cwd, *own, *noEmit, err, row.cwd, row.own, row.noEmit)
    }
  }

  // The parser reads letters exactly, so only the filtered list is compared.
  letters := []string{"--CWD", "/a", "--NOEMIT", "--OutDir=dist"}
  if got := Filter(letters, public, flag.NewFlagSet("letters", flag.ContinueOnError)); !slices.Equal(got, letters) {
    t.Errorf("%q leaves %q", letters, got)
  }
  if got := Filter([]string{"--own-path", "a"}, public, flag.NewFlagSet("other", flag.ContinueOnError)); len(got) != 0 {
    t.Errorf("an option of one command passed another command: %q", got)
  }
}
