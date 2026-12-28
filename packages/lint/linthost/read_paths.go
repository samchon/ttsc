// Which members of a name an expression reads, for the rules that compare such
// reads with a written list of dependencies.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// reactReadPath is the value that a callback reads: a name with the members taken
// from it. The first named parts are what the callback depends on. A method call
// passes its object, so it depends on the object, but an entry that lists the
// method covers the call too. The same holds for the member that reactReadPaths
// stops at.
type reactReadPath struct {
  parts []string
  named int
}

// reactReadPaths returns the values that the read of a name takes. A pattern that
// takes the name apart reads each member it lists.
//
// The reader depends on the object of a member named stop and not on the member.
// React keeps a ref and writes its `current` without a render. An empty stop
// names no member.
func reactReadPaths(reference *shimast.Node, stop string) []reactReadPath {
  parts := []string{identifierText(reference)}
  stopped := 0
  take := func(parts []string, name string) reactReadPath {
    path := reactReadPath{append(slices.Clone(parts), name), len(parts) + 1}
    if stopped != 0 {
      path.named = stopped
    } else if stop != "" && name == stop {
      path.named = len(parts)
    }
    return path
  }
  whole := []reactReadPath{{parts, len(parts)}}
  node, parent := outsideWrappers(reference)
  for parent != nil {
    member, ok := referenceMemberParts(parent)
    if !ok || member.object != node || member.staticKey == nil {
      break
    }
    path := take(parts, *member.staticKey)
    if path.named < len(path.parts) {
      stopped = path.named
    }
    node, parent = outsideWrappers(parent)
    if parent != nil && parent.Kind == shimast.KindCallExpression && parent.Expression() == node {
      return []reactReadPath{{path.parts, min(path.named, len(parts))}}
    }
    parts, whole = path.parts, []reactReadPath{path}
  }
  if parent == nil || parent.Kind != shimast.KindVariableDeclaration || parent.Initializer() != node ||
    parent.Name().Kind != shimast.KindObjectBindingPattern {
    return whole
  }
  var members []reactReadPath
  for _, element := range parent.Name().AsBindingPattern().Elements.Nodes {
    binding := element.AsBindingElement()
    key := binding.PropertyName
    if key == nil {
      key = element.Name()
    }
    name, ok := staticPropertyName(key)
    if !ok || binding.DotDotDotToken != nil {
      return whole
    }
    members = append(members, take(parts, name))
  }
  if len(members) == 0 {
    return whole
  }
  return members
}

// reactPathCovered reports whether one of paths is path or an object that path
// goes through.
func reactPathCovered(paths [][]string, path []string) bool {
  return slices.ContainsFunc(paths, func(listed []string) bool {
    return len(listed) <= len(path) && slices.Equal(listed, path[:len(listed)])
  })
}
