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
// from every other one; a host without it stores no answers. read reads one file
// of the project, for the compiler too; nil is os.ReadFile.
type serveHost struct {
  git         graph.GitCommand
  environment func(string) string
  producer    graph.Producer
  executable  string
  read        func(string) ([]byte, error)
}

func nativeServeHost() serveHost {
  return serveHost{git: graph.RunGit, environment: os.Getenv, producer: serveProducer(), executable: executableIdentity(os.Executable())}
}

// executableIdentity tells the file of a build from the one that takes its
// place, or is empty when it cannot. Package managers give every file of every
// version one modification time, and two versions can have one size, so the
// place on the disk and the time of its last change belong to it.
func executableIdentity(path string, err error) string {
  if err != nil {
    return ""
  }
  metadata := readDiskMetadata(path)
  if metadata.status != diskFile {
    return ""
  }
  return fmt.Sprintf("%s\x00%v", path, metadata)
}
