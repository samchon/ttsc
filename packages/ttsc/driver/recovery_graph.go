package driver

import (
  "sort"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// recoveryGraph retains the predicates already observed before a failed load.
// Empty source/config populations make no Program-membership claim; every
// observed path is universal recovery input, including missing candidates.
// Snapshotting and proof projection perform no new filesystem operation. Work
// and returned storage follow observed paths/predicates plus path sorting.
func recoveryGraph(observer *inputledger.Ledger, cwd string) *TransformGraph {
  graph := &TransformGraph{
    Edges: map[string][]string{}, Globals: []string{}, Configs: []string{},
    UseCaseSensitiveFileNames: observer.CaseSensitivity() == shimtspath.CaseSensitive,
  }
  for _, input := range observer.Paths() {
    graph.ResolutionInputs = append(graph.ResolutionInputs, TransformOutputKey(cwd, input))
  }
  sort.Strings(graph.ResolutionInputs)
  graph.attachObservedInputProof(observer, cwd)
  return graph
}
