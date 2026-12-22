package main

import (
  "os"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// preparedDumpProjection carries the actual graph and its owning completion.
// Ignore membership is evaluated outside the compiler/state owner, then applied
// to this exact graph. A failed publication leaves its change pending.
type preparedDumpProjection struct {
  built   *graph.Graph
  publish func(map[string]bool) (*graph.Dump, error)
}

// preparedShardProjection separates graph preparation from Git acquisition.
// A fallback is another prepared graph, not a canned transaction: callers must
// evaluate membership for that graph before completing it too.
type preparedShardProjection struct {
  built   *graph.Graph
  change  *graphChange
  publish func(map[string]bool) (*serveGraphSnapshot, *serveGraphStore, *preparedShardProjection, error)
}

// completeShardProjection applies already evaluated membership to an actual
// prepared graph. Its returned continuation preserves partial/full fallback.
func completeShardProjection(prepared *preparedShardProjection, ignored map[string]bool) (*serveGraphSnapshot, *serveGraphStore, *preparedShardProjection, error) {
  return prepared.publish(ignored)
}

// publishShardProjection asks for the ignore membership of each exact
// prepared graph, including a complete fallback that replaces a partial graph.
func publishShardProjection(prepared *preparedShardProjection, ignored *ignoredMembership) (*serveGraphSnapshot, *serveGraphStore, error) {
  for {
    snapshot, store, fallback, err := completeShardProjection(prepared, ignored.answer(prepared.built, prepared.change.full))
    if err != nil || fallback == nil {
      return snapshot, store, err
    }
    prepared = fallback
  }
}

// serveHost is what a resident server takes from outside its process: the Git
// command that judges ignored sources, the variables that place its
// configuration, and the name its snapshots carry.
type serveHost struct {
  git         graph.GitCommand
  environment func(string) string
  producer    graph.Producer
}

func nativeServeHost() serveHost {
  return serveHost{git: graph.RunGit, environment: os.Getenv, producer: serveProducer()}
}
