package linthost

import (
  "maps"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// packageAnswer names the package that a file of the Program belongs to.
type packageAnswer struct {
  File string `json:"file"`
  // ID is the name of the package and the path of the file in it, such as
  // `semver/index.d.ts`. It is empty for a file of the project and for one below
  // no named package.
  ID string `json:"id,omitempty"`
  // External tells that the Program found the file by the name of a package.
  External bool `json:"external,omitempty"`
}

// packageOf answers for file, whose package has the name in the nearest manifest
// that holds one. The folder can have another name, as that of an alias or of a
// linked package does.
//
// The compiler keeps every manifest it read when it loaded the Program, those of
// the packages it entered among them, and reads another at most once.
func (m programModules) packageOf(file *shimast.SourceFile) packageAnswer {
  name := file.FileName()
  answer := packageAnswer{File: string(name)}
  if m.program == nil || !m.program.IsSourceFileFromExternalLibrary(file) {
    return answer
  }
  answer.External = true
  for directory := shimtspath.FileDirectory(name); ; {
    directory = m.program.GetNearestAncestorDirectoryWithPackageJson(directory)
    if directory == "" {
      return answer
    }
    if manifest := m.program.GetPackageJsonInfo(shimtspath.ResolveFile(directory, "package.json")); manifest != nil {
      if owner, ok := manifest.Contents.Name.GetValue(); ok && owner != "" {
        answer.ID = owner + "/" + strings.TrimPrefix(string(name)[len(directory):], "/")
        return answer
      }
    }
    parent := shimtspath.GetDirectoryPath(string(directory))
    if parent == string(directory) {
      return answer
    }
    directory = shimtspath.RootedDirectoryPath(parent)
  }
}

// packagesStand reports whether the answers an earlier Program gave are the ones
// of this Program.
func (m programModules) packagesStand(answers []packageAnswer) bool {
  return !slices.ContainsFunc(answers, func(answer packageAnswer) bool {
    file := m.program.GetSourceFile(shimtspath.RootedFilePath(answer.File))
    return file == nil || m.packageOf(file) != answer
  })
}

// isLibrary reports whether file is one of the libraries of TypeScript.
func (m programModules) isLibrary(file *shimast.SourceFile) bool {
  return isBundledSourceFile(file) || m.program != nil && m.program.IsSourceFileDefaultLibrary(file.PathKey())
}

// isCaseSensitive reports whether two paths of the Program that differ in case
// alone name two files.
func (m programModules) isCaseSensitive() bool {
  return m.program == nil || m.program.UseCaseSensitiveFileNames()
}

// packageOf answers for the package of a declaration. The type findings of the
// file then last as long as that answer.
func (c *Context) packageOf(declaration *shimast.SourceFile) packageAnswer {
  if c.external == nil {
    return c.modules.packageOf(declaration)
  }
  name := string(declaration.FileName())
  answer, known := c.external.packages[name]
  if !known {
    answer = c.modules.packageOf(declaration)
    if c.external.packages == nil {
      c.external.packages = map[string]packageAnswer{}
    }
    c.external.packages[name] = answer
  }
  return answer
}

// typePackages returns the packages that the rules of both walks asked for, in
// the order of their files.
func (f *fileLint) typePackages() []packageAnswer {
  asked := maps.Clone(f.syntax.external.packages)
  if asked == nil {
    asked = f.typed.external.packages
  } else {
    maps.Copy(asked, f.typed.external.packages)
  }
  var answers []packageAnswer
  for _, name := range slices.Sorted(maps.Keys(asked)) {
    answers = append(answers, asked[name])
  }
  return answers
}
