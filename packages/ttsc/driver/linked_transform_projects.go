package driver

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

const linkedTransformProjectsEnv = "TTSC_LINKED_TRANSFORM_PROJECTS"

// linkedTransformProjects selects an owning project per configured entry.
// A negative entry applies to every Program source. Registrations optionally
// maps entries to binary registration positions, so one library can serve
// more than one project or position in a chain.
type linkedTransformProjects struct {
  Projects      []linkedTransformProject `json:"projects"`
  Entries       []int                    `json:"entries"`
  Registrations []int                    `json:"registrations,omitempty"`
}

// linkedTransformProject gives one project its own config, output sources and
// configuration base. Each registration serving it uses that same selection.
type linkedTransformProject struct {
  Cwd      string   `json:"cwd"`
  Tsconfig string   `json:"tsconfig"`
  Sources  []string `json:"sources"`
}

// loadLinkedTransformProjects admits only emit hooks when the launcher has
// selected file-scoped execution. A preamble or Program hook needs the whole
// project and must be dispatched through the ordinary project lane.
func loadLinkedTransformProjects(entries []PluginEntry) (*linkedTransformProjects, error) {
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
  for index, project := range plan.Projects {
    if !filepath.IsAbs(project.Cwd) || !filepath.IsAbs(project.Tsconfig) {
      return nil, fmt.Errorf("ttsc driver: file transform project %d needs absolute config and working directory paths", index)
    }
  }
  for index, project := range plan.Entries {
    plugin, ok := plan.pluginAt(index)
    _, emit := plugin.(EmitTransformPlugin)
    _, preamble := plugin.(SourcePreamblePlugin)
    _, program := plugin.(ProgramPlugin)
    if !ok || !emit || preamble || program || entries[index].Stage != "transform" {
      return nil, fmt.Errorf("ttsc driver: linked entry %d requires project-scoped execution", index)
    }
    if project < -1 || project >= len(plan.Projects) {
      return nil, fmt.Errorf("ttsc driver: linked entry %d names an unknown file transform project", index)
    }
  }
  return &plan, nil
}

// pluginAt resolves the registration for a configured entry. The entry index
// still identifies its own options, project and input observations.
func (plan *linkedTransformProjects) pluginAt(index int) (any, bool) {
  if plan != nil && plan.Registrations != nil {
    index = plan.Registrations[index]
  }
  return registeredPlugin(index)
}

func (state linkedPluginState) pluginAt(index int) (any, bool) {
  return state.transformScopes.pluginAt(index)
}

// sourceProjects resolves the plan against the current Program and assigns
// each source a single owning chain before any transform factory runs.
// Chain zero serves unassigned sources. Project i uses chain i+1.
func (plan *linkedTransformProjects) sourceProjects(program *Program) (map[*shimast.SourceFile]int, error) {
  if plan == nil {
    return nil, nil
  }
  owners := make(map[*shimast.SourceFile]int)
  cwd := program.TSProgram.GetCurrentDirectory()
  for index, project := range plan.Projects {
    for _, source := range project.Sources {
      if !filepath.IsAbs(source) {
        return nil, fmt.Errorf("ttsc driver: file transform source is not absolute: %s", source)
      }
      file := program.TSProgram.GetSourceFile(shimtspath.ToRootedFilePath(source, cwd))
      if file == nil {
        return nil, fmt.Errorf("ttsc driver: file transform source is absent from the Program: %s", source)
      }
      chain := index + 1
      if previous := owners[file]; previous != 0 && previous != chain {
        return nil, fmt.Errorf("ttsc driver: source %q belongs to multiple file transform projects: %q and %q", file.FileName(), plan.Projects[previous-1].Tsconfig, project.Tsconfig)
      }
      owners[file] = chain
    }
  }
  return owners, nil
}

// linkedEmitTransforms keeps one ordered chain per project, selected by the
// original Program source even when an earlier transform replaces its tree.
type linkedEmitTransforms struct {
  sources map[*shimast.SourceFile]int
  chains  [][]PluginTransform
  active  bool
}
