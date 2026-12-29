package driver

import (
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

const linkedTransformProjectsEnv = "TTSC_LINKED_TRANSFORM_PROJECTS"

// ErrLinkedTransformPlanIncomplete reports that the emitted Program names a
// source the launcher's plan did not classify. Nothing has been written.
var ErrLinkedTransformPlanIncomplete = errors.New("ttsc driver: file transform plan does not cover the emitted sources")

// linkedTransformProjects selects an owning project per configured entry.
// A negative entry applies to every Program source. Registrations optionally
// maps entries to binary registration positions, so one library can serve
// more than one project or position in a chain.
//
// Default names the project whose chain serves sources no project claims;
// without it those sources receive only the unrestricted hooks. A launcher
// that names a default must classify every emitted source before any write.
type linkedTransformProjects struct {
  Projects      []linkedTransformProject `json:"projects"`
  Entries       []int                    `json:"entries"`
  Registrations []int                    `json:"registrations,omitempty"`
  Default       *int                     `json:"default,omitempty"`
  Unowned       []string                 `json:"unowned,omitempty"`

  // admitted marks the projects whose hooks all run per file. A project with
  // a preamble or Program hook keeps the ordinary project path: its hooks stay
  // off and its sources follow the default chain. inactive drops every
  // project, because a default or unrestricted hook needs the whole Program.
  admitted []bool
  inactive bool
}

// linkedTransformProject gives one project its own config, output sources and
// configuration base. Each registration serving it uses that same selection.
// Only the invoking project's tsconfig governs compiler options and Program
// membership; sibling projects contribute only their plugin chains.
type linkedTransformProject struct {
  Cwd      string   `json:"cwd"`
  Tsconfig string   `json:"tsconfig"`
  Sources  []string `json:"sources"`
}

// loadLinkedTransformProjects reads the plan the launcher selected for
// file-scoped execution. Only emit hooks run per file. A project with a
// preamble or Program hook keeps the ordinary project path, and such a hook on
// the default or unrestricted chain keeps the whole Program on that path.
func loadLinkedTransformProjects(entries []PluginEntry, registry []any) (*linkedTransformProjects, error) {
  file := os.Getenv(linkedTransformProjectsEnv)
  if file == "" {
    return nil, nil
  }
  if !filepath.IsAbs(file) {
    return nil, fmt.Errorf("ttsc driver: %s must name an absolute plan path", linkedTransformProjectsEnv)
  }
  raw, err := os.ReadFile(file)
  if err != nil {
    return nil, fmt.Errorf("ttsc driver: read file transform plan: %w", err)
  }
  var plan linkedTransformProjects
  if err := json.Unmarshal(raw, &plan); err != nil {
    return nil, fmt.Errorf("ttsc driver: invalid %s: %w", linkedTransformProjectsEnv, err)
  }
  if len(plan.Entries) != len(entries) {
    return nil, fmt.Errorf("ttsc driver: file transform projects must match linked entries")
  }
  if plan.Registrations != nil && len(plan.Registrations) != len(entries) {
    return nil, fmt.Errorf("ttsc driver: file transform registrations must match linked entries")
  }
  if plan.Default != nil && (*plan.Default < 0 || *plan.Default >= len(plan.Projects)) {
    return nil, fmt.Errorf("ttsc driver: file transform default names an unknown project")
  }
  for index, project := range plan.Projects {
    if !filepath.IsAbs(project.Cwd) || !filepath.IsAbs(project.Tsconfig) {
      return nil, fmt.Errorf("ttsc driver: file transform project %d needs absolute config and working directory paths", index)
    }
  }
  plan.admitted = make([]bool, len(plan.Projects))
  for index := range plan.admitted {
    plan.admitted[index] = true
  }
  for index, project := range plan.Entries {
    plugin, ok := linkedPluginState{entries: entries, registry: registry, transformScopes: &plan}.pluginAt(index)
    if !ok {
      return nil, fmt.Errorf("ttsc driver: linked plugin entry %d was requested but no linked plugin registered at that position", index)
    }
    if project < -1 || project >= len(plan.Projects) {
      return nil, fmt.Errorf("ttsc driver: linked entry %d names an unknown file transform project", index)
    }
    _, emit := plugin.(EmitTransformPlugin)
    _, preamble := plugin.(SourcePreamblePlugin)
    _, program := plugin.(ProgramPlugin)
    if emit && !preamble && !program && entries[index].Stage == "transform" {
      continue
    }
    if project < 0 || plan.isDefault(project) {
      plan.inactive = true
    } else {
      plan.admitted[project] = false
    }
  }
  return &plan, nil
}

func (plan *linkedTransformProjects) isDefault(project int) bool {
  return plan.Default != nil && *plan.Default == project
}

// hooks reports whether a configured entry runs at all, and owned reports a
// project-scoped entry, which joins only its project's emit chain.
func (plan *linkedTransformProjects) hooks(index int) (runs bool, owned bool) {
  if plan == nil {
    return true, false
  }
  project := plan.Entries[index]
  if project < 0 || plan.isDefault(project) {
    return true, false
  }
  return !plan.inactive && plan.admitted[project], true
}

// pluginAt resolves the plugin of a configured entry: its own one, or the
// registration at the position the plan or the entry order names. The entry
// index still identifies its own options, project and input observations.
func (state linkedPluginState) pluginAt(index int) (any, bool) {
  if index < len(state.entries) && state.entries[index].Plugin != nil {
    return state.entries[index].Plugin, true
  }
  if plan := state.transformScopes; plan != nil && plan.Registrations != nil {
    index = plan.Registrations[index]
  }
  if index < 0 || index >= len(state.registry) {
    return nil, false
  }
  return state.registry[index], true
}

// sourceProjects resolves the plan against the current Program and assigns
// each source a single owning chain before any transform factory runs.
// Chain zero serves unassigned sources, or the default project's chain when
// one is named. Project i uses chain i+1. A planned source the Program no
// longer contains needs no chain.
func (plan *linkedTransformProjects) sourceProjects(program *Program) (map[*shimast.SourceFile]int, int, error) {
  if plan == nil {
    return nil, 0, nil
  }
  fallback := 0
  if plan.Default != nil {
    fallback = *plan.Default + 1
  }
  owners := make(map[*shimast.SourceFile]int)
  if plan.inactive {
    return owners, fallback, nil
  }
  claimants := make(map[*shimast.SourceFile]int)
  cwd := program.TSProgram.GetCurrentDirectory()
  for index, project := range plan.Projects {
    if plan.isDefault(index) {
      continue
    }
    for _, source := range project.Sources {
      if !filepath.IsAbs(source) {
        return nil, 0, fmt.Errorf("ttsc driver: file transform source is not absolute: %s", source)
      }
      file := program.TSProgram.GetSourceFile(shimtspath.ToRootedFilePath(source, cwd))
      if file == nil {
        continue
      }
      claimant := index + 1
      if previous := claimants[file]; previous != 0 && previous != claimant {
        return nil, 0, fmt.Errorf("ttsc driver: source %q belongs to multiple file transform projects: %q and %q", file.FileName(), plan.Projects[previous-1].Tsconfig, project.Tsconfig)
      }
      claimants[file] = claimant
      chain := claimant
      // A known whole-project hook keeps the default chain. Its sources
      // have already been classified and must not trigger discovery again.
      if !plan.admitted[index] {
        chain = fallback
      }
      owners[file] = chain
    }
  }
  return owners, fallback, nil
}

// validateCoverage rejects a source first reached after the launcher's
// compiler listing, before an incorrect default transform could write it.
func (plan *linkedTransformProjects) validateCoverage(program *Program, owners map[*shimast.SourceFile]int, files []*shimast.SourceFile) error {
  cwd := program.TSProgram.GetCurrentDirectory()
  for _, source := range plan.Unowned {
    if !filepath.IsAbs(source) {
      return fmt.Errorf("ttsc driver: file transform unowned source is not absolute: %s", source)
    }
    if file := program.TSProgram.GetSourceFile(shimtspath.ToRootedFilePath(source, cwd)); file != nil {
      if _, owned := owners[file]; !owned && plan.Default != nil {
        owners[file] = *plan.Default + 1
      }
    }
  }
  for _, file := range files {
    if _, ok := owners[file]; !ok {
      return fmt.Errorf("%w: %s", ErrLinkedTransformPlanIncomplete, file.FileName())
    }
  }
  return nil
}

// linkedEmitTransforms keeps one ordered chain per project, selected by the
// original Program source even when an earlier transform replaces its tree.
type linkedEmitTransforms struct {
  files    []*shimast.SourceFile
  sources  map[*shimast.SourceFile]int
  fallback int
  chains   [][]PluginTransform
  active   bool
}

// chainFor selects the chain of an original Program source.
func (selected linkedEmitTransforms) chainFor(file *shimast.SourceFile) []PluginTransform {
  if chain, ok := selected.sources[file]; ok {
    return selected.chains[chain]
  }
  return selected.chains[selected.fallback]
}
