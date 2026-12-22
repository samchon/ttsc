package main

import (
  "io"
  "os"
  "strings"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// runSourceDumpCommand runs the dump command without a Git command. The leading
// dispatch word is supplied by these source command fixtures.
func runSourceDumpCommand(args []string) int {
  if len(args) == 0 || strings.TrimSpace(args[0]) != "dump" {
    return 2
  }
  return runDump(args[1:], noGit)
}

// noGit answers for a repository that ignores nothing.
func noGit([]string, string) ([]byte, error) { return nil, nil }

// sameDirectory compares two spellings of a directory, which differ by links and
// letter case between a temporary directory and the compiler's paths.
func sameDirectory(left, right string) bool {
  first, firstErr := os.Stat(left)
  second, secondErr := os.Stat(right)
  return firstErr == nil && secondErr == nil && os.SameFile(first, second)
}

// sourceServeHost is a server host without a Git command.
func sourceServeHost() serveHost {
  return serveHost{git: noGit, producer: serveProducer()}
}

func snapshotGraphState(session *graphSession) (*graph.Dump, string, bool, error) {
  session.ignored.git, session.ignored.environment = noGit, nil
  return session.Snapshot()
}

func projectGraphDump(session *graphSession) (graph.Dump, error) {
  dump, err := session.prepareDumpProjection().publish(nil)
  if err != nil {
    return graph.Dump{}, err
  }
  return *dump, nil
}

func projectGraphShards(prepared *preparedShardProjection) (*serveGraphSnapshot, *serveGraphStore, error) {
  for {
    snapshot, store, fallback, err := completeShardProjection(prepared, nil)
    if err != nil || fallback == nil {
      return snapshot, store, err
    }
    prepared = fallback
  }
}

func projectFullGraphShards(session *graphSession) (*serveGraphSnapshot, *serveGraphStore, error) {
  prepared, err := session.prepareFullShardProjection()
  if err != nil {
    return nil, nil, err
  }
  return projectGraphShards(prepared)
}

func snapshotGraphShardState(session *graphSession) (*serveGraphSnapshot, string, bool, error) {
  session.ignored.git, session.ignored.environment = noGit, nil
  snapshot, mode, changed, _, _, err := session.snapshotShardsWithTiming()
  return snapshot, mode, changed, err
}

func serveSourceSnapshots(input io.Reader, output io.Writer, cwd, tsconfig string) int {
  return serveSnapshotRequests(input, output, cwd, tsconfig, nil, sourceServeHost(), driver.LoadProgramOptions{}, residentmemory.New(func() {}, time.Hour))
}

func serveSourceSnapshotsWithArtifacts(input io.Reader, output io.Writer, cwd, tsconfig string, artifacts []graph.Artifact) int {
  return serveSnapshotRequests(input, output, cwd, tsconfig, artifacts, sourceServeHost(), driver.LoadProgramOptions{}, residentmemory.New(func() {}, time.Hour))
}
