package driver

import (
  "path/filepath"
  "reflect"
  "slices"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// SourceTransform must produce ApplyProgram's source output without modifying
// or retaining any compiler node. A factory belongs to one plugin occurrence
// in one request. Only its context may supply inputs outside a source file.
// A nil callback leaves the previous stage's files intact.
type sourceTransformPlugin interface {
  ProgramPlugin
  CheckingProgramPlugin
  SourceTransform(PluginContext) (func(*ast.SourceFile) *ast.SourceFile, error)
}

func (state linkedPluginState) sourceTransforms() []sourceTransformPlugin {
  if state.transformScopes != nil || len(state.entries) == 0 {
    return nil
  }
  transforms := make([]sourceTransformPlugin, len(state.entries))
  for index, entry := range state.entries {
    plugin, found := state.pluginAt(index)
    transform, supported := plugin.(sourceTransformPlugin)
    _, preamble := plugin.(SourcePreamblePlugin)
    if !found || !supported || preamble || entry.Stage != "transform" {
      return nil
    }
    transforms[index] = transform
  }
  return transforms
}

func (p *Program) projectSources() error {
  files := p.sourceFilesRaw()
  for index, plugin := range p.sourceTransforms {
    project, err := plugin.SourceTransform(p.plugins.contextAt(index, p.plugins.entries[index]))
    if err != nil {
      return err
    }
    if project == nil {
      continue
    }
    for i, source := range files {
      files[i] = project(source)
    }
  }
  p.projectedSources = files
  return nil
}

// The serial serve loop owns the previous generation until the new facade
// commits. Keep its checked Program only when the fresh config has identical
// roots and compiler semantics. Config names may differ within one directory.
// References, mappers, check plugins and preambles never enter this path.
func (p *Program) reuseSourceProgram(cwd string, parsed *tsoptions.ParsedCommandLine, snapshot *compilationSnapshotFS) bool {
  if p == nil || p.sourceInputs == nil || p.plugins.cwd != cwd ||
    p.wholeDiagnosticsOf != p.TSProgram || len(p.wholeDiagnostics) != 0 ||
    !slices.Equal(p.ParsedConfig.FileNames(), parsed.FileNames()) {
    return false
  }
  previous, next := p.ParsedConfig.CompilerOptions(), *parsed.CompilerOptions()
  if filepath.Dir(string(previous.ConfigFilePath)) != filepath.Dir(string(next.ConfigFilePath)) {
    return false
  }
  next.ConfigFilePath = previous.ConfigFilePath
  return reflect.DeepEqual(previous, &next) && p.sourceInputs.matchesSnapshot(snapshot)
}

// Replay only compiler operations. Config parsing, plugin observations and
// resolution graph publication belong to the fresh owner. Snapshot hits also
// feed a replacement construction if a later predicate differs.
func (inputs *inputObservationFS) matchesSnapshot(current *compilationSnapshotFS) bool {
  if inputs.caseSensitivity != vfs.CaseSensitivityOf(current) {
    return false
  }
  prior := inputs.FS.(*compilationSnapshotFS)
  for _, key := range inputs.observationOrder {
    observed := inputs.observations[key]
    path, ok := tspath.TryRootedPathFromAbsolute(tspath.NormalizePath(inputs.observationSpellings[key]))
    if !ok || observed.failure != "" {
      return false
    }
    proof := observed.proof
    if proof.FileExists != nil || proof.ReadFile != nil {
      file, ok := tspath.TryRootedFilePathFromAbsolute(string(path))
      if !ok || proof.FileExists != nil && current.FileExists(file) != *proof.FileExists {
        return false
      }
      if proof.ReadFile != nil {
        text, read := current.ReadFile(file)
        previous, found := prior.data.Reads[key]
        if !found || read != previous.OK || text != previous.Text {
          return false
        }
      }
    }
    if proof.DirectoryExists != nil || proof.AccessibleEntries != nil {
      directory := tspath.RootedDirectoryPathFromPath(path)
      if proof.DirectoryExists != nil && current.DirectoryExists(directory) != *proof.DirectoryExists ||
        proof.AccessibleEntries != nil && !reflect.DeepEqual(current.GetAccessibleEntries(directory), prior.data.Entries[key]) {
        return false
      }
    }
    if proof.Realpath != nil && string(current.Realpath(path)) != prior.data.Realpaths[key] ||
      proof.Stat != nil && !reflect.DeepEqual(current.Stat(path), prior.Stat(path)) {
      return false
    }
  }
  return true
}
