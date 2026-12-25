package main

import (
  "bytes"
  "io"
  "os"
  "strings"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// runSourceDumpCommand runs the dump command without a Git command. The leading
// dispatch word is supplied by these source command fixtures. It returns the
// status and what the command wrote to stdout and stderr.
func runSourceDumpCommand(args []string) (int, string, string) {
  if len(args) == 0 || strings.TrimSpace(args[0]) != "dump" {
    return 2, "", ""
  }
  var output, diagnostics bytes.Buffer
  code := command{stdout: &output, stderr: &diagnostics, getwd: os.Getwd}.runDump(args[1:], noGit)
  return code, output.String(), diagnostics.String()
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

func projectFullGraphShards(session *graphSession) (*serveGraphSnapshot, *serveGraphStore, error) {
  prepared, err := session.prepareFullShardProjection()
  if err != nil {
    return nil, nil, err
  }
  return prepared.publish(nil, false)
}

func snapshotGraphShardState(session *graphSession) (*serveGraphSnapshot, string, bool, error) {
  return snapshotGraphShardStateAs(session, false)
}

func snapshotGraphShardStateAs(session *graphSession, compact bool) (*serveGraphSnapshot, string, bool, error) {
  session.ignored.git, session.ignored.environment = noGit, nil
  snapshot, mode, changed, _, _, err := session.snapshotShardsWithTiming(compact)
  return snapshot, mode, changed, err
}

func serveSourceSnapshots(input io.Reader, output io.Writer, cwd, tsconfig string) int {
  return serveSourceSnapshotsWithArtifacts(input, output, cwd, tsconfig, nil)
}

func serveSourceSnapshotsWithArtifacts(input io.Reader, output io.Writer, cwd, tsconfig string, artifacts []graph.Artifact) int {
  return serveSourceCommand(command{stdin: input, stdout: output, stderr: os.Stderr}, cwd, tsconfig, artifacts)
}

// serveSourceCommand answers the requests that c reads, without a Git command.
func serveSourceCommand(c command, cwd, tsconfig string, artifacts []graph.Artifact) int {
  return c.serveSnapshotRequests(cwd, tsconfig, artifacts, sourceServeHost(), driver.LoadProgramOptions{}, residentmemory.New(func() {}, time.Hour))
}
