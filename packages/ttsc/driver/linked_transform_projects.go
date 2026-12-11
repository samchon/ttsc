package driver

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

const linkedTransformProjectsEnv = "TTSC_LINKED_TRANSFORM_PROJECTS"

// linkedTransformProjects selects an owning project per linked registration.
// A negative entry keeps the registration applicable to every Program source.
// The launcher establishes compatibility before publishing this private plan.
type linkedTransformProjects struct {
  Projects []linkedTransformProject `json:"projects"`
  Entries  []int                    `json:"entries"`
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
  for index, project := range plan.Projects {
    if !filepath.IsAbs(project.Cwd) || !filepath.IsAbs(project.Tsconfig) {
      return nil, fmt.Errorf("ttsc driver: file transform project %d needs absolute config and working directory paths", index)
    }
  }
  for index, project := range plan.Entries {
    plugin, ok := registeredPlugin(index)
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

// sourceProjects resolves the plan against the current Program and assigns
// each source a single owning project before any transform factory runs.
func (plan *linkedTransformProjects) sourceProjects(program *Program) (map[string]int, error) {
  if plan == nil {
    return nil, nil
  }
  owners := make(map[string]int)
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
      name := string(file.FileName())
      if owner, exists := owners[name]; exists && owner != index {
        return nil, fmt.Errorf("ttsc driver: source %q belongs to multiple file transform projects: %q and %q", name, plan.Projects[owner].Tsconfig, project.Tsconfig)
      }
      owners[name] = index
    }
  }
  return owners, nil
}

// scopeLinkedTransform gates one transform in the existing ordered chain.
func scopeLinkedTransform(owners map[string]int, project int, next PluginTransform) PluginTransform {
  return func(ec *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
    if owner, selected := owners[string(file.FileName())]; selected && owner == project {
      return next(ec, file)
    }
    return file
  }
}
