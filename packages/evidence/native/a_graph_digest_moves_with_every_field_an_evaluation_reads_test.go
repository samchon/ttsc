package evidence

import (
  "encoding/json"
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies the key of a kept evaluation moves with every field an evaluation or
 * a diagnostic reads.
 *
 * A field the key leaves out keeps old findings after an edit that moved only
 * it, so the case visits the declared fields themselves: one added later must
 * join the key or the short list of fields nothing evaluates.
 *
 * 1. Change one field of an inventory, unit, declaration, review and problem at a time.
 * 2. Require another inventory digest, except for the parse products nothing evaluates.
 * 3. Move text across a field boundary and require another digest.
 * 4. Change each argument of the evaluation key, and each map in turn.
 *
 * @evidence contracts/testing.md#behavioral-verification computeInventorySemanticHash and graphEvaluationDigest are called on inventories that differ from one empty base in one field each.
 * @evidence contracts/testing.md#independent-expectations The fields come from the types by reflection, and the exempt ones are named here: the source with what is parsed from it again, and the digest itself.
 * @evidence contracts/testing.md#distinguishing-cases Every string, flag, number, list and set moves alone. Equal joined text split elsewhere, a severity without a new message, and one inventory filed under another kind or key also move the key.
 * @evidence contracts/testing.md#execution-ownership TestAGraphDigestMovesWithEveryFieldAnEvaluationReads is a Go unit entry that hashes values in memory.
 */
func TestAGraphDigestMovesWithEveryFieldAnEvaluationReads(t *testing.T) {
  exempt := map[string]bool{
    "inventory.Source": true, "inventory.Imports": true, "inventory.Exports": true,
    "inventory.UnitNodes": true, "inventory.UnitContent": true,
    "inventory.SemanticHash": true, "inventory.HasSemanticHash": true,
  }
  fresh := func() *artifactInventory {
    return &artifactInventory{
      Units:        []*evidenceUnit{{}},
      Declarations: []*evidenceDeclaration{{}},
      Reviews:      []*evidenceReview{{}},
      Problems:     []inventoryProblem{{}},
    }
  }
  base := computeInventorySemanticHash(fresh())
  for owner, part := range map[string]func(*artifactInventory) any{
    "inventory":   func(inventory *artifactInventory) any { return inventory },
    "unit":        func(inventory *artifactInventory) any { return inventory.Units[0] },
    "declaration": func(inventory *artifactInventory) any { return inventory.Declarations[0] },
    "review":      func(inventory *artifactInventory) any { return inventory.Reviews[0] },
    "problem":     func(inventory *artifactInventory) any { return &inventory.Problems[0] },
  } {
    fields := reflect.TypeOf(part(fresh())).Elem()
    for index := range fields.NumField() {
      name := owner + "." + fields.Field(index).Name
      inventory := fresh()
      changeField(t, name, reflect.ValueOf(part(inventory)).Elem().Field(index))
      if moved := computeInventorySemanticHash(inventory) != base; moved == exempt[name] {
        t.Errorf("%s changed and the digest moved = %t", name, moved)
      }
    }
  }
  if computeInventorySemanticHash(&artifactInventory{Address: "a", Path: "b"}) == computeInventorySemanticHash(&artifactInventory{Address: "ab"}) {
    t.Error("two texts share the digest of their joined text")
  }

  type maps = map[string]*artifactInventory
  type key struct {
    root     string
    severity rule.Severity
    options  string
    before   graphDiagnostics
    kinds    graphInventories
  }
  digest := func(k key) [32]byte {
    return graphEvaluationDigest(k.root, k.severity, json.RawMessage(k.options), k.before, k.kinds)
  }
  start := func() key {
    return key{root: "/root", severity: rule.SeverityError, options: "{}", before: graphDiagnostics{{Message: "m", Severity: rule.SeverityWarn}}}
  }
  seen := map[[32]byte]string{digest(start()): "the base"}
  for name, change := range map[string]func(*key){
    "root":               func(k *key) { k.root = "/other" },
    "severity":           func(k *key) { k.severity = rule.SeverityWarn },
    "options":            func(k *key) { k.options = "[]" },
    "diagnostic message": func(k *key) { k.before[0].Message = "n" },
    "diagnostic level":   func(k *key) { k.before[0].Severity = rule.SeverityError },
    "no diagnostic":      func(k *key) { k.before = nil },
    "typescript":         func(k *key) { k.kinds.TypeScript = maps{"a": fresh()} },
    "markdown":           func(k *key) { k.kinds.Markdown = maps{"a": fresh()} },
    "prisma":             func(k *key) { k.kinds.Prisma = maps{"a": fresh()} },
    "swagger":            func(k *key) { k.kinds.Swagger = maps{"a": fresh()} },
    "another path":       func(k *key) { k.kinds.Markdown = maps{"b": fresh()} },
    "an empty entry":     func(k *key) { k.kinds.Markdown = maps{"a": nil} },
    "a published digest": func(k *key) {
      k.kinds.Markdown = maps{"a": {HasSemanticHash: true, SemanticHash: [32]byte{1}}}
    },
  } {
    k := start()
    change(&k)
    sum := digest(k)
    if other, taken := seen[sum]; taken {
      t.Errorf("%s has the key of %s", name, other)
    }
    seen[sum] = name
  }
}

// changeField gives one field of a zero value another value.
func changeField(t *testing.T, name string, field reflect.Value) {
  t.Helper()
  switch field.Kind() {
  case reflect.String:
    field.SetString("changed")
  case reflect.Bool:
    field.SetBool(true)
  case reflect.Int:
    field.SetInt(1)
  case reflect.Pointer:
    field.Set(reflect.New(field.Type().Elem()))
  case reflect.Array:
    field.Index(0).SetUint(1)
  case reflect.Slice:
    field.Set(reflect.Append(field, reflect.Zero(field.Type().Elem())))
  case reflect.Map:
    value := reflect.Zero(field.Type().Elem())
    if value.Kind() == reflect.Bool {
      value = reflect.ValueOf(true)
    }
    field.Set(reflect.MakeMap(field.Type()))
    field.SetMapIndex(reflect.ValueOf("changed"), value)
  default:
    t.Fatalf("%s has the kind %s, which this case cannot change", name, field.Kind())
  }
}
