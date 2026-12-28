package evidence

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies each registered rule of the package tells the host when to run it
 * and what it takes.
 *
 * The host dispatches a rule by these answers alone. A rule that visits another
 * node never runs, one that reads declaration files reports on installed code,
 * and one that accepts options it ignores hides a wrong setting.
 *
 * 1. Read the rules that the package registered.
 * 2. Compare each file rule's node, declaration files and options.
 * 3. Require the project rule under its name, reading through the host's reader.
 *
 * @evidence contracts/testing.md#behavioral-verification rule.Registered and rule.RegisteredProjects return the rules that the host will find, and the case asks each through the contributor interfaces.
 * @evidence contracts/testing.md#independent-expectations The names are those the documents give, and each answer is a literal of the table.
 * @evidence contracts/testing.md#distinguishing-cases evidence/documented alone takes options. The other three refuse them.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceRulesDeclareHowTheHostRunsThem is a Go unit entry that reads the registry of its own process.
 */
func TestEvidenceRulesDeclareHowTheHostRunsThem(t *testing.T) {
  options := map[string]bool{
    "evidence/documented": true,
    "evidence/review":     false,
    "evidence/singular":   false,
    "evidence/todo":       false,
  }
  found := map[string]bool{}
  for _, registered := range rule.Registered() {
    accepted, known := options[registered.Name()]
    if !known {
      continue
    }
    found[registered.Name()] = true
    if visits := registered.Visits(); !reflect.DeepEqual(visits, []shimast.Kind{shimast.KindSourceFile}) {
      t.Errorf("%s visits %v", registered.Name(), visits)
    }
    if declarations, ok := registered.(rule.DeclarationFileRule); !ok || declarations.VisitsDeclarationFiles() {
      t.Errorf("%s runs on declaration files", registered.Name())
    }
    // A rule without the interface accepts options.
    refusing, ok := registered.(rule.OptionsRule)
    if accepts := !ok || refusing.AcceptsTtscLintOptions(); accepts != accepted {
      t.Errorf("%s accepts options: %t, want %t", registered.Name(), accepts, accepted)
    }
  }
  if len(found) != len(options) {
    t.Errorf("registered %v", found)
  }

  graphs := 0
  for _, registered := range rule.RegisteredProjects() {
    if registered.Name() != "evidence/graph" {
      continue
    }
    graphs++
    if reader, ok := registered.(rule.ProjectInputObservationRule); !ok || !reader.UsesProjectInputReader() {
      t.Error("evidence/graph reads beside the host's reader")
    }
  }
  if graphs != 1 {
    t.Errorf("evidence/graph is registered %d times", graphs)
  }
}
