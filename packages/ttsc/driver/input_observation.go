package driver

import (
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TransformInputReadObservation is inputledger.Read under its name in the
// transform envelope.
//
// @evidence contracts/common.md#principled-implementation An alias keeps one type for the record of the driver and for the public envelope.
// @evidence contracts/common.md#clear-and-simple-design The package that records the answers defines them, and plugin authors keep the published name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No second structure is converted into the first one.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner and the use of the name.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds no resource.
type TransformInputReadObservation = inputledger.Read

// TransformInputRealpathObservation is inputledger.Realpath under its name in
// the transform envelope.
//
// @evidence contracts/common.md#principled-implementation An alias keeps one type for the record of the driver and for the public envelope.
// @evidence contracts/common.md#clear-and-simple-design The package that records the answers defines them, and plugin authors keep the published name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No second structure is converted into the first one.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner and the use of the name.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds no resource.
type TransformInputRealpathObservation = inputledger.Realpath

// TransformInputEntriesObservation is inputledger.Entries under its name in the
// transform envelope.
//
// @evidence contracts/common.md#principled-implementation An alias keeps one type for the record of the driver and for the public envelope.
// @evidence contracts/common.md#clear-and-simple-design The package that records the answers defines them, and plugin authors keep the published name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No second structure is converted into the first one.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner and the use of the name.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds no resource.
type TransformInputEntriesObservation = inputledger.Entries

// TransformInputObservation is inputledger.Observation under its name in the
// transform envelope.
//
// @evidence contracts/common.md#principled-implementation An alias keeps one type for the record of the driver and for the public envelope.
// @evidence contracts/common.md#clear-and-simple-design The package that records the answers defines them, and plugin authors keep the published name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No second structure is converted into the first one.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner and the use of the name.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds no resource.
type TransformInputObservation = inputledger.Observation

// NativeInputPredicate is inputledger.NativePredicate under its name in the
// transform envelope.
//
// @evidence contracts/common.md#principled-implementation An alias keeps one type for the record of the driver and for the public envelope.
// @evidence contracts/common.md#clear-and-simple-design The package that records the answers defines them, and plugin authors keep the published name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No second structure is converted into the first one.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner and the use of the name.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The type performs no operation.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type performs no operation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type performs no operation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type holds no resource.
type NativeInputPredicate = inputledger.NativePredicate

// ObserveListing is inputledger.ObserveListing.
//
// @evidence contracts/common.md#principled-implementation The one rule for a recorded listing answers.
// @evidence contracts/common.md#clear-and-simple-design The call is passed on.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is decided here.
// @evidence contracts/common.md#meaningful-documentation The sentence names the owner, which documents the answer.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The call is passed on.
// @evidenceExclude contracts/performance.md#efficient-algorithms The call is passed on.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The call is passed on.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The call is passed on.
func ObserveListing(entries vfs.Entries) TransformInputObservation {
  return inputledger.ObserveListing(entries)
}

// CompilerObservations reports every filesystem predicate the compiler asked
// while this Program was loaded, checked and emitted, keyed by the native
// absolute spelling each path was first asked under, and whether that
// population is a complete proof of the Program's inputs.
//
// Projected sources contribute their reads even before a full check (#3506).
// Under the same filesystem case policy, equal answers reproduce the
// configuration, root files, resolved modules and source text. The graph omits
// questions outside its input classes. Files embedded in the compiler
// binary are excluded.
//
// A failed read is an answer that must still fail. Conflicting answers,
// mapper dependency declarations and errors collecting them set complete
// to false. An incomplete population authorizes no reuse.
//
// Call it after the last compiler operation whose reads must be covered.
// The caller owns the map and borrows its nested values read-only.
// Later compiler reads do not change the returned observations.
//
// @evidence contracts/common.md#principled-implementation The configuration and source ledgers cover the compiler's reads. Both must agree on shared predicates. Conflicts and unobserved mapper dependencies withdraw completeness.
// @evidence contracts/common.md#clear-and-simple-design The ledgers join their own records, and the Program adds what its mappers could not name.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No path is re-read to repair a failed observation and no predicate is inferred for a path the compiler did not ask about.
// @evidence contracts/common.md#meaningful-documentation The caller knows when to query, which values are borrowed and what a complete population proves.
// @evidence contracts/portability.md#os-neutral-implementation The ledgers share the filesystem's case policy. Each key retains its first native spelling alongside the adapter's physical identity.
// @evidence contracts/performance.md#efficient-algorithms One pass over both recorded path lists with keyed lookups, including any shared directory entries compared for agreement. No filesystem request is made.
// @evidence contracts/performance.md#reuse-equivalent-work Each lexical key yields one proof from recorded predicates, including reads through a matching physical target.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned map holds one predicate record per observed path and transfers to the caller; the ledgers keep their own population for the Program's lifetime and no handle is acquired.
func (p *Program) CompilerObservations() (observations map[string]TransformInputObservation, complete bool) {
  if p == nil || p.inputObserver == nil {
    return nil, false
  }
  observations, complete = inputledger.Observations(p.inputObserver, p.sourceInputs)
  return observations, complete && len(p.mapperDependencies) == 0 && p.mapperDependencyError == nil
}
