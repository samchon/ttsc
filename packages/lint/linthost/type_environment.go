package linthost

import (
  "reflect"

  shimcore "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/tsoptions"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// typeEnvironment holds the compiler options one Program checks its files with:
// the project's own and those of every project it references, whose sources are
// checked under their own options.
type typeEnvironment struct {
  options    *shimcore.CompilerOptions
  references []*shimcore.CompilerOptions
}

func typeEnvironmentOf(prog *program) *typeEnvironment {
  environment := &typeEnvironment{options: prog.tsProgram.Options()}
  prog.tsProgram.RangeResolvedProjectReference(func(_ shimtspath.PathKey, config, _ *tsoptions.ParsedCommandLine, _ int) bool {
    var options *shimcore.CompilerOptions
    if config != nil {
      options = config.CompilerOptions()
    }
    environment.references = append(environment.references, options)
    return true
  })
  return environment
}

// equal reports whether both environments give every option the same value. Any
// difference counts, whether or not it can move a type.
func (e *typeEnvironment) equal(other *typeEnvironment) bool {
  if e.options != other.options && !reflect.DeepEqual(e.options, other.options) {
    return false
  }
  if len(e.references) != len(other.references) {
    return false
  }
  for i, options := range e.references {
    if options != other.references[i] && !reflect.DeepEqual(options, other.references[i]) {
      return false
    }
  }
  return true
}
