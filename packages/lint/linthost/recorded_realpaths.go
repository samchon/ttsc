package linthost

import (
  "maps"
  "strings"
)

// recordedRealpaths returns realpaths as a record for Node names them: witness
// gives each path the name that fs.realpathSync.native answers, which on a
// mapped network drive is the one of its share (#3717). The given map, which
// the host keeps comparing with its own lookups, is left as it is.
func recordedRealpaths(realpaths map[string]*string, witness func(string) string) map[string]*string {
  recorded := maps.Clone(realpaths)
  for name, physical := range recorded {
    recorded[name] = recordedRealpath(physical, witness)
  }
  return recorded
}

// recordedDependencies is recordedRealpaths for the inputs of a config.
func recordedDependencies(dependencies []configDependencyFingerprint, witness func(string) string) []configDependencyFingerprint {
  recorded := append([]configDependencyFingerprint(nil), dependencies...)
  for index := range recorded {
    recorded[index].Realpath = recordedRealpath(recorded[index].Realpath, witness)
  }
  return recorded
}

func recordedRealpath(physical *string, witness func(string) string) *string {
  if physical == nil {
    return nil
  }
  name := witness(*physical)
  return &name
}

// hostRealpath returns the name the host has for a recorded physical path. The
// config evaluator records the share for a file on a mapped drive, where every
// lookup of the host names the drive. The drive is taken only when its own
// record would be the same, so an input that has moved keeps the record and
// proves nothing.
func hostRealpath(location string, recorded *string, physical func(string) *string, witness func(string) string) *string {
  if recorded == nil || !namesShare(*recorded) || namesShare(location) {
    return recorded
  }
  current := physical(location)
  if current == nil || namesShare(*current) || !sameConfigDependencyRealpath(recordedRealpath(current, witness), recorded) {
    return recorded
  }
  return current
}

func namesShare(location string) bool { return strings.HasPrefix(location, `\\`) }
