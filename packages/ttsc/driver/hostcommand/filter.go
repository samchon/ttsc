// Package hostcommand holds what every native host does with the command line
// that the launcher gives it.
package hostcommand

import (
  "flag"
  "strings"
)

// Filter returns the arguments that command can parse, in their order and
// spelling.
//
// The launcher sends the options of the whole toolchain, and package flag ends a
// command at the first one that it does not know. Filter keeps the options in
// public, which maps a lower-case name to whether the option takes a value, and
// those that command declares itself. The compiler ignores the letter case of a
// name, and so does public. The value of an option without = is the next
// argument.
//
// An unknown option goes together with the next argument, unless that begins
// with a dash or the option holds its value behind =. One dash and two mean the
// same. The argument -- ends the options: it stays with everything behind it.
//
// @evidence contracts/common.md#principled-implementation Each decision follows the grammar of package flag, which parses the result: one or two dashes, a value behind = or in the next argument, and an end at --.
// @evidence contracts/common.md#clear-and-simple-design Every host gives its public list and its flag set, and no host walks its arguments itself.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No option is known by name here, and the errors of known options are left to the parser.
// @evidence contracts/common.md#meaningful-documentation The comment states both sources of a known name, the fate of values and the meaning of --.
// @evidenceExclude contracts/portability.md#os-neutral-implementation It reads argument strings only and touches neither a path nor the system.
// @evidence contracts/performance.md#efficient-algorithms One pass looks each option up in maps.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A command filters its line once.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result belongs to the caller and holds no resource.
func Filter(args []string, public map[string]bool, command *flag.FlagSet) []string {
  kept := make([]string, 0, len(args))
  for i := 0; i < len(args); i++ {
    arg := args[i]
    if arg == "--" {
      return append(kept, args[i:]...)
    }
    if arg == "-" || !strings.HasPrefix(arg, "-") {
      kept = append(kept, arg)
      continue
    }
    name, _, inline := strings.Cut(strings.TrimPrefix(arg[1:], "-"), "=")
    valued, known := public[strings.ToLower(name)]
    if !known {
      valued, known = declared(command, name)
    }
    if known {
      kept = append(kept, arg)
    }
    if inline || i+1 == len(args) {
      continue
    }
    switch next := args[i+1]; {
    case known && valued:
      kept = append(kept, next)
      i++
    case !known && !strings.HasPrefix(next, "-"):
      i++
    }
  }
  return kept
}

// declared answers for an option of command itself. Package flag marks the ones
// without a value by IsBoolFlag.
func declared(command *flag.FlagSet, name string) (valued, known bool) {
  option := command.Lookup(name)
  if option == nil {
    return false, false
  }
  boolean, ok := option.Value.(interface{ IsBoolFlag() bool })
  return !ok || !boolean.IsBoolFlag(), true
}
