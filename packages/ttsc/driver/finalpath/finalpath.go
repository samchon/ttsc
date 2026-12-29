// Package finalpath asks Windows where an opened file or directory really
// lies, and names the answer as the rest of a project is named.
//
// Windows answers `\\server\share\project` for a directory on a mapped network
// drive. TypeScript 7.1 opens no network path, although it works on the drive,
// and a volume or prefix compared with `Z:\project` differs
// (samchon/ttsc#3717). The launcher names its physical paths by the same rule.
package finalpath

import "strings"

// lookup resolves path by native, and gives a network answer the name of the
// folder that led to it.
func lookup(path string, native func(string) (string, error)) (string, error) {
  physical, err := native(path)
  if err != nil {
    return "", err
  }
  return keepDrive(path, physical, native), nil
}

// keepDrive names physical, the native answer for location, below the drive or
// folder it was reached by when the answer names a network share. That is the
// first folder from the root of the drive downward whose own answer is a part
// of the share that holds physical. Links stay resolved, so two spellings of
// one file still have one physical path. A location that names the share itself
// keeps the answer. The launcher has the same rule, and both are held to
// test/fixtures/unit/kept-drives.json (samchon/ttsc#4031).
func keepDrive(location, physical string, native func(string) (string, error)) string {
  if !isNetworkPath(physical) {
    return physical
  }
  named := strings.TrimPrefix(strings.ReplaceAll(location, "/", `\`), `\\?\`)
  if !startsWithDrive(named) {
    return physical
  }
  folder := strings.ToUpper(named[:1]) + `:\`
  components := pathComponents(named[3:])
  for index := 0; ; index++ {
    // A folder can be closed to this user although a file in it is open.
    if share, err := native(folder); err == nil && isNetworkPath(share) {
      if rest, held := componentsBelow(share, physical); held {
        return joinComponents(folder, rest...)
      }
    }
    // Native has answered for the location itself already.
    if index+1 >= len(components) {
      return joinComponents(folder, components[index:]...)
    }
    folder = joinComponents(folder, components[index])
  }
}

// shareName undoes keepDrive for physical, a path without links: a path on a
// drive that native answers by a share is named by that share. Only the root of
// a drive that mapped reports is looked up.
func shareName(physical string, mapped func(root string) bool, native func(string) (string, error)) string {
  if !startsWithDrive(physical) || !mapped(physical[:3]) {
    return physical
  }
  share, err := native(physical[:3])
  if err != nil || !isNetworkPath(share) {
    return physical
  }
  return joinComponents(share, pathComponents(physical[3:])...)
}

// componentsBelow returns what physical adds to folder, which names the same
// share, or false when physical lies elsewhere.
func componentsBelow(folder, physical string) ([]string, bool) {
  above, all := pathComponents(folder), pathComponents(physical)
  if len(above) > len(all) {
    return nil, false
  }
  for index, component := range above {
    if !strings.EqualFold(component, all[index]) {
      return nil, false
    }
  }
  return all[len(above):], true
}

func joinComponents(folder string, components ...string) string {
  if len(components) == 0 {
    return folder
  }
  return strings.TrimSuffix(folder, `\`) + `\` + strings.Join(components, `\`)
}

func pathComponents(path string) []string {
  return strings.FieldsFunc(path, func(char rune) bool { return char == '\\' })
}

func startsWithDrive(path string) bool {
  return len(path) >= 3 && path[1] == ':' && path[2] == '\\'
}

func isNetworkPath(path string) bool { return strings.HasPrefix(path, `\\`) }
