package utility

import (
  "os"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// transformGeneration is one project's committed answer: the session that can
// move it forward, the prints it produced, and the graph it published.
type transformGeneration struct {
  id      string
  session *driver.Session
  overlay *driver.OverlayFS
  prints  map[string]printedSource
  parsed  map[*shimast.SourceFile]struct{}
  graph   *driver.TransformGraph
}

// advance applies a certified change set to generation. It reports false when
// the set is not a content edit of resident files, so the caller loads fresh.
func (s *transformServeState) advance(generation *transformGeneration, request transformServeRequest, opts *hostOptions, telemetry *transformServeTelemetry) bool {
  if generation == nil || generation.session == nil || len(request.External) != 0 {
    return false
  }
  prog := generation.session.Program()
  if prog == nil {
    return false
  }
  edits := make([]driver.SessionEdit, 0, len(request.Changed))
  changedKeys := map[string]struct{}{}
  for _, location := range request.Changed {
    resolved, err := filepath.Abs(location)
    if err != nil {
      return false
    }
    resolved = filepath.Clean(resolved)
    if !generation.session.Contains(resolved) {
      return false
    }
    content, err := os.ReadFile(resolved)
    if err != nil {
      return false
    }
    telemetry.SourceReads++
    prog.ForgetSnapshotReads([]string{resolved})
    prog.ForgetObservedInputs([]string{resolved})
    edits = append(edits, driver.SessionEdit{Path: resolved, Content: string(content)})
    changedKeys[apiOutputKey(opts.cwd, resolved)] = struct{}{}
  }
  updates, loads := generation.session.ApplyAll(edits)
  telemetry.ProgramUpdates += updates
  telemetry.ProgramLoads += loads
  prog.ResetSourceProjection()
  opts.residentProgram = prog
  opts.resolutionSources = changedKeys
  if len(changedKeys) == 0 {
    opts.resolutionSources = map[string]struct{}{}
  }
  return true
}

func parsedFileCount(generation *transformGeneration, prog *driver.Program) int {
  if prog == nil || prog.TSProgram == nil {
    return 0
  }
  count := 0
  for _, file := range prog.TSProgram.SourceFiles() {
    if generation != nil && generation.parsed != nil {
      if _, kept := generation.parsed[file]; kept {
        continue
      }
    }
    count++
  }
  return count
}

func snapshotWrites(prog *driver.Program) int {
  if prog == nil {
    return 0
  }
  // PublishCompilationSnapshot detaches the document, so the count is read
  // from the value saved beside the program before that call. The program
  // method reads the live document; callers invoke this before publish.
  return prog.CompilationSnapshotWrites()
}
