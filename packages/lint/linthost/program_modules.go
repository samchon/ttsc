package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// programModules answers which file a Program resolved a module specifier to, and
// what else a rule may ask the Program without a checker. The compiler resolved
// all of them when it loaded the Program. The zero value has no Program and knows
// no file.
type programModules struct{ program *shimcompiler.Program }

// moduleAnswer is the file that one specifier of a source named, or an empty
// path if the Program resolved it to none.
type moduleAnswer struct {
  Specifier string `json:"specifier"`
  Path      string `json:"path,omitempty"`
}

// path returns the file that specifier, a string literal of file, names. It is
// also known for a script or a JSON file, and for one the Program did not load.
// The compiler has followed the links of a package folder.
func (m programModules) path(file *shimast.SourceFile, specifier *shimast.Node) string {
  if m.program == nil {
    return ""
  }
  resolved := m.program.GetResolvedModuleFromModuleSpecifier(file, specifier)
  if !resolved.IsResolved() {
    return ""
  }
  // A project reference resolves to its output and loads its source.
  if source := shimcompiler.SourceFileForResolvedModule(m.program, resolved); source != nil {
    return string(source.FileName())
  }
  return string(resolved.ResolvedFileName)
}

// answers returns what each specifier of file with a text of asked names, in
// source order. One text can name two files, by an import and a `require`. A
// text that no import of the file has, such as that of a `require` in a
// TypeScript file, has no answer in any Program.
func (m programModules) answers(file *shimast.SourceFile, asked map[string]struct{}) []moduleAnswer {
  if len(asked) == 0 {
    return nil
  }
  var answers []moduleAnswer
  for _, specifier := range file.Imports() {
    if _, ok := asked[specifier.Text()]; ok {
      answers = append(answers, moduleAnswer{Specifier: specifier.Text(), Path: m.path(file, specifier)})
    }
  }
  return answers
}

// stand reports whether the answers an earlier Program gave for the same source
// are the ones of this Program.
func (m programModules) stand(file *shimast.SourceFile, answers []moduleAnswer) bool {
  if len(answers) == 0 {
    return true
  }
  for _, specifier := range file.Imports() {
    // The answers hold every specifier of a text, so the next one is the only
    // candidate.
    if len(answers) == 0 || specifier.Text() != answers[0].Specifier {
      continue
    }
    if m.path(file, specifier) != answers[0].Path {
      return false
    }
    answers = answers[1:]
  }
  return len(answers) == 0
}

// moduleFile returns the file that the Program resolved specifier to. The
// findings of the file then last as long as that answer.
func (c *Context) moduleFile(specifier *shimast.Node) (string, bool) {
  if c.external != nil {
    if c.external.modules == nil {
      c.external.modules = map[string]struct{}{}
    }
    c.external.modules[specifier.Text()] = struct{}{}
  }
  path := c.modules.path(c.File, specifier)
  return path, path != ""
}

// isolatedDeclarations reports whether the Program asks every exported
// declaration to spell its type.
func (m programModules) isolatedDeclarations() bool {
  return m.program != nil && m.program.Options().IsolatedDeclarations.IsTrue()
}

// isolatedDeclarations answers for the Program of the file. The findings of the
// file then last as long as that answer.
func (c *Context) isolatedDeclarations() bool {
  answer := c.modules.isolatedDeclarations()
  if c.external != nil {
    c.external.isolatedDeclarations = &answer
  }
  return answer
}
