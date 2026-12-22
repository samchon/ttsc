package main

import (
  "fmt"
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
// The decision between a partial and a complete graph is made before either is
// built, so one membership answer completes it. publish also takes whether the
// receiver asked for a compact transaction.
type preparedShardProjection struct {
  built   *graph.Graph
  change  *graphChange
  publish func(ignored map[string]bool, compact bool) (*serveGraphSnapshot, *serveGraphStore, error)
}

// serveHost is what a resident server takes from outside its process: the Git
// command that judges ignored sources, the variables that place its
// configuration, and the name its snapshots carry. executable tells this build
// from every other one; a host without it stores no answers.
type serveHost struct {
  git         graph.GitCommand
  environment func(string) string
  producer    graph.Producer
  executable  string
}

func nativeServeHost() serveHost {
  return serveHost{git: graph.RunGit, environment: os.Getenv, producer: serveProducer(), executable: executableIdentity()}
}

// executableIdentity names the running file and what a rebuild of it changes,
// or is empty when the file cannot be found.
func executableIdentity() string {
  executable, err := os.Executable()
  if err != nil {
    return ""
  }
  file, err := os.Stat(executable)
  if err != nil {
    return ""
  }
  return fmt.Sprintf("%s\x00%d\x00%d", executable, file.Size(), file.ModTime().UnixNano())
}
