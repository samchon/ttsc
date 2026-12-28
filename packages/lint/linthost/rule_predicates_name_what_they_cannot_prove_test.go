package linthost

import (
  "errors"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestRulePredicatesNameWhatTheyCannotProve verifies the reason a check gives
// for a configuration input that cannot be proved, and the records it publishes
// for the others.
//
//  1. Attach the recorded inputs of a row to an empty set of observations.
//  2. Require the authored reason and the kinds and scopes that remain.
//
// @evidence contracts/testing.md#behavioral-verification The projection that a check publishes runs over authored records.
// @evidence contracts/testing.md#independent-expectations One input has one content and one physical path, so records of one kind may differ in their scope alone.
// @evidence contracts/testing.md#distinguishing-cases Digest, physical path and stability change one at a time, beside a record of another kind, a second scope and an equal record.
// @evidence contracts/testing.md#execution-ownership Records are authored in memory. Content mappers are a fake that only declares its inputs.
func TestRulePredicatesNameWhatTheyCannotProve(t *testing.T) {
  one, two := "/one", "/two"
  record := func(kind, scope, digest string, physical *string) configDependencyFingerprint {
    return configDependencyFingerprint{Path: "input", Kind: kind, Scope: scope, Digest: digest, Realpath: physical, IdentityStable: true}
  }
  unstable := record("file", "watch", "1", &one)
  unstable.IdentityStable = false
  base := record("file", "watch", "1", &one)
  for _, row := range []struct {
    name    string
    inputs  []configDependencyFingerprint
    read    *nativeInputPredicate
    failure string
    want    []string
  }{
    {name: "one record", inputs: []configDependencyFingerprint{base}, want: []string{"file:watch"}},
    {name: "an equal record", inputs: []configDependencyFingerprint{base, base}, want: []string{"file:watch"}},
    {name: "another scope", inputs: []configDependencyFingerprint{base, record("file", "cache", "1", &one)}, want: []string{"file:cache", "file:watch"}},
    {name: "another kind", inputs: []configDependencyFingerprint{base, record("entry", "watch", "2", nil)}, want: []string{"entry:watch", "file:watch"}},
    {name: "another content", inputs: []configDependencyFingerprint{base, record("file", "cache", "2", &one)}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
    {name: "another physical path", inputs: []configDependencyFingerprint{base, record("file", "cache", "1", &two)}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
    {name: "no stable identity", inputs: []configDependencyFingerprint{unstable}, failure: "config-identity-unavailable", want: []string{"file:watch"}},
    {name: "a stable and an unstable identity", inputs: []configDependencyFingerprint{unstable, record("file", "cache", "1", &one)}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
    {name: "a contributor that read another content", inputs: []configDependencyFingerprint{base},
      read: &nativeInputPredicate{Kind: "file", Scope: "cache", Digest: "2", Realpath: &one, IdentityStable: true}, failure: "config-predicate-conflict", want: []string{"file:cache", "file:watch"}},
  } {
    reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
    if row.read != nil {
      reader.nativeInputs["input"] = *row.read
    }
    observations, failures := map[string]transformInputObservation{}, map[string]string{}
    prog := &program{configInputs: row.inputs, inputReader: reader}
    paths := prog.attachRulePredicates(observations, failures, func(name string) string { return "key/" + name })
    if !slices.Equal(paths, []string{"key/input"}) || failures["key/input"] != row.failure {
      t.Errorf("%s: %q is refused for %q, want %q", row.name, paths, failures["key/input"], row.failure)
    }
    var got []string
    for _, predicate := range observations["key/input"].NativePredicates {
      got = append(got, predicate.Kind+":"+predicate.Scope)
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s: published %q, want %q", row.name, got, row.want)
    }
  }

  // An input that a content mapper only declares was never observed.
  for _, row := range []struct {
    name    string
    mappers declaredInputs
    want    bool
  }{
    {name: "no declared input", want: true},
    {name: "a declared input", mappers: declaredInputs{names: []string{"input"}}},
    {name: "mappers that failed", mappers: declaredInputs{err: errors.New("failed")}},
  } {
    if got := declaresNoInputs(row.mappers); got != row.want {
      t.Errorf("%s: complete = %t, want %t", row.name, got, row.want)
    }
  }
}

// declaredInputs stands for the content mappers of a Program.
type declaredInputs struct {
  names []string
  err   error
}

func (d declaredInputs) Dependencies() ([]string, error) { return d.names, d.err }
