package driver

import (
  "path/filepath"
  "reflect"
  "slices"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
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

// resumedSourceTransform is a sourceTransformPlugin whose outputs depend on more
// than their own file, so every generation asks for all of them again. It can
// recognize an output that stays the same, and returns the tree it made before.
//
// previous is the state the last generation of this Program returned, and nil in
// the first. The driver keeps the state with the Program, so it may hold trees
// of that Program's files and what was projected from them, and nothing else of
// a generation: neither its compiler Program nor its checker.
type resumedSourceTransform interface {
  sourceTransformPlugin
  ResumeSourceTransform(ctx PluginContext, previous any) (project func(*ast.SourceFile) *ast.SourceFile, state any, err error)
}

// sourceTransformSlot is one projecting plugin and its manifest index.
type sourceTransformSlot struct {
  index  int
  plugin sourceTransformPlugin
}

func (state linkedPluginState) sourceTransforms() []sourceTransformSlot {
  if state.transformScopes != nil || len(state.entries) == 0 {
    return nil
  }
  var transforms []sourceTransformSlot
  for index, entry := range state.entries {
    plugin, found := state.pluginAt(index)
    if !found {
      return nil
    }
    // A preamble is parsed text, not a mutation. A check that does not mutate
    // leaves the trees alone. Either may sit beside a projecting transform
    // (samchon/ttsc#2161).
    if _, preamble := plugin.(SourcePreamblePlugin); preamble && entry.Stage != "transform" {
      continue
    }
    if entry.Stage == "check" {
      if _, checking := plugin.(CheckingProgramPlugin); checking {
        continue
      }
      if _, diagnostic := plugin.(linkedDiagnosticPlugin); diagnostic {
        continue
      }
      if _, programPlugin := plugin.(ProgramPlugin); programPlugin {
        return nil
      }
      continue
    }
    if entry.Stage != "transform" {
      return nil
    }
    if _, preamble := plugin.(SourcePreamblePlugin); preamble {
      if _, programPlugin := plugin.(ProgramPlugin); !programPlugin {
        continue
      }
    }
    transform, supported := plugin.(sourceTransformPlugin)
    if !supported {
      return nil
    }
    transforms = append(transforms, sourceTransformSlot{index: index, plugin: transform})
  }
  if len(transforms) == 0 {
    return nil
  }
  return transforms
}

// sourceProjection is one projecting plugin's work on a resident Program.
//
// A plugin that declared every file complete and named no other file computes
// each output from that file and the host inputs. The trees it produced
// therefore stay valid for every file an edit did not replace; a changed host
// input loads a new Program, which starts without them. Its transform is bound
// to the compiler Program it was created for, whose checker it may have kept,
// so an edit that replaces that Program creates the transform again. Any other
// plugin projects every file again, over the state a resumedSourceTransform
// left.
type sourceProjection struct {
  plugin  sourceTransformPlugin
  context PluginContext
  project func(*ast.SourceFile) *ast.SourceFile
  bound   *shimcompiler.Program
  settled bool
  results map[*ast.SourceFile]*ast.SourceFile
  state   any
}

// bind creates the transform for the current generation of p.
func (projection *sourceProjection) bind(p *Program) (err error) {
  // The projection may read the clean Program's checker. It must not keep
  // a node from it (samchon/ttsc#2161).
  projection.context.program = p
  if resumed, ok := projection.plugin.(resumedSourceTransform); ok {
    projection.project, projection.state, err = resumed.ResumeSourceTransform(projection.context, projection.state)
  } else {
    projection.project, err = projection.plugin.SourceTransform(projection.context)
  }
  if err == nil {
    projection.bound = p.TSProgram
  }
  return err
}

func (p *Program) projectSources() error {
  if p.sourceProjections == nil {
    for _, slot := range p.sourceTransforms {
      p.sourceProjections = append(p.sourceProjections, &sourceProjection{
        plugin:  slot.plugin,
        context: p.plugins.contextAt(slot.index, p.plugins.entries[slot.index]),
      })
    }
  }
  files := p.sourceFilesRaw()
  stable := true
  for index, projection := range p.sourceProjections {
    if !projection.settled || projection.bound != p.TSProgram {
      stable = false
      if err := projection.bind(p); err != nil {
        projection.project, projection.bound = nil, nil
        return err
      }
    }
    // A settled prefix of the same generation has the same inputs in the
    // same order. A resumed stage breaks that guarantee for all later ones.
    if stable {
      if projection.project != nil {
        for i, source := range files {
          files[i] = projection.results[source]
        }
      }
      continue
    }
    declaration := p.plugins.declarations.lookup(p.sourceTransforms[index].index)
    projection.apply(files, declaration)
  }
  p.projectedSources = files
  return nil
}

// apply keeps the new index only if the plugin declared its dependencies
// complete. A callback may finish that declaration on the last file. Until
// then keep just the input references, without building a speculative map.
func (projection *sourceProjection) apply(files []*ast.SourceFile, declaration *pluginFileDeclaration) {
  var inputs []*ast.SourceFile
  if projection.project != nil {
    inputs = slices.Clone(files)
    for i, source := range inputs {
      result, kept := projection.results[source]
      if !kept {
        result = projection.project(source)
      }
      files[i] = result
    }
  }
  projection.settled = declaration.coversEveryFile()
  projection.results = nil
  if !projection.settled {
    // Only the explicit state goes to ResumeSourceTransform. Its callback
    // may still hold the previous state (samchon/ttsc#3149).
    projection.project, projection.bound = nil, nil
  } else if len(inputs) != 0 {
    projection.results = make(map[*ast.SourceFile]*ast.SourceFile, len(inputs))
    for i, source := range inputs {
      projection.results[source] = files[i]
    }
  }
}

// The serial serve loop owns the previous generation until the new facade
// commits. Keep its checked Program only when the fresh config has identical
// roots, project references, preamble and compiler semantics. A reference
// redirects imports and is neither a root nor an option, so an added one shows
// in no recorded input (samchon/ttsc#2926). Config names may differ within one
// directory. Content mappers never enter this path: their host replaces text
// after the snapshot read, and retaining the Program releases those processes.
func (p *Program) reuseSourceProgram(cwd string, parsed *tsoptions.ParsedCommandLine, snapshot *compilationSnapshotFS, preamble string) bool {
  if p == nil || p.sourceInputs == nil || p.plugins.cwd != cwd || p.SourcePreamble != preamble ||
    p.wholeDiagnosticsOf != p.TSProgram || len(p.wholeDiagnostics) != 0 ||
    !slices.Equal(p.ParsedConfig.FileNames(), parsed.FileNames()) ||
    !reflect.DeepEqual(p.ParsedConfig.ProjectReferences(), parsed.ProjectReferences()) {
    return false
  }
  previous, next := p.ParsedConfig.CompilerOptions(), *parsed.CompilerOptions()
  if filepath.Dir(string(previous.ConfigFilePath)) != filepath.Dir(string(next.ConfigFilePath)) {
    return false
  }
  next.ConfigFilePath = previous.ConfigFilePath
  return reflect.DeepEqual(previous, &next) && inputsMatchSnapshot(p.sourceInputs, snapshot)
}

// inputsMatchSnapshot reports whether current gives every answer that inputs
// hold. Replay only compiler operations. Config parsing, plugin observations and
// resolution graph publication belong to the fresh owner. Snapshot hits also
// feed a replacement construction if a later predicate differs.
func inputsMatchSnapshot(inputs *inputledger.Ledger, current *compilationSnapshotFS) bool {
  if inputs.CaseSensitivity() != vfs.CaseSensitivityOf(current) {
    return false
  }
  prior := inputs.FS.(*compilationSnapshotFS)
  for held := range inputledger.Answers(inputs, nil) {
    key, proof := held.Key, held.Observation
    path, ok := tspath.TryRootedPathFromAbsolute(tspath.NormalizePath(held.Path))
    if !ok || held.Failure != "" {
      return false
    }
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
      if proof.DirectoryExists != nil && current.DirectoryExists(directory) != *proof.DirectoryExists {
        return false
      }
      if proof.AccessibleEntries != nil {
        previous, found := prior.data.Entries[key]
        if !found || !sameSnapshotEntries(current.GetAccessibleEntries(directory), previous) {
          return false
        }
      }
    }
    if proof.Stat != nil {
      previous, found := prior.data.Stats[key]
      if !found || !sameSnapshotInfo(current.stat(path), previous) {
        return false
      }
    }
    if proof.Realpath != nil && string(current.Realpath(path)) != prior.data.Realpaths[key] {
      return false
    }
  }
  return true
}
