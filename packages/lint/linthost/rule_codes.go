package linthost

import (
  _ "embed"
  "encoding/json"
  "fmt"
  "sync"

  "github.com/samchon/ttsc/packages/lint/internal/rulecode"
)

//go:generate go run ../tools/rulecodes -root ..

// ruleCodeLedgerJSON is the append-only compatibility ledger for built-in
// rules. Removed names stay in the ledger so their codes are never reused.
//
//go:embed rule_codes.json
var ruleCodeLedgerJSON []byte

var builtInRuleCodes = mustLoadBuiltInRuleCodes()

// contributedCodes holds the codes of a registry's rules outside the ledger.
type contributedCodes struct {
  mu     sync.Mutex
  byName map[string]int32
  stale  bool
}

func mustLoadBuiltInRuleCodes() map[string]int32 {
  var ledger map[string]int32
  if err := json.Unmarshal(ruleCodeLedgerJSON, &ledger); err != nil {
    panic(fmt.Sprintf("@ttsc/lint: parse rule code ledger: %v", err))
  }
  if len(ledger) == 0 {
    panic("@ttsc/lint: rule code ledger is empty; restore it from version control")
  }
  validated, err := rulecode.Allocate(ledger, nil)
  if err != nil {
    panic(fmt.Sprintf("@ttsc/lint: invalid rule code ledger: %v", err))
  }
  return validated
}

// invalidate marks the contributed-rule assignment stale. Register calls it
// only for names absent from the frozen built-in ledger.
func (c *contributedCodes) invalidate() {
  c.mu.Lock()
  c.stale = true
  c.mu.Unlock()
}

// RuleCode returns the collision-free positive TS-style code for a rule.
// Built-in assignments come from the append-only ledger. Runtime contributor
// assignments are recomputed over the complete sorted contributor set, so the
// same set receives the same codes regardless of registration order.
// An unregistered name receives a provisional allocation with that name added;
// this temporary set never replaces the registered-set cache. Registration
// must finish before concurrent readers; the registry itself is not synchronized.
//
// @evidence contracts/common.md#principled-implementation Frozen built-in assignments are preserved while complete sorted contributor names receive collision-free assignments from the same reserved code interval; temporary unregistered lookups do not publish a different membership into the registered cache.
// @evidence contracts/common.md#clear-and-simple-design One public lookup centralizes the compatibility ledger and invalidated runtime allocation.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The append-only ledger is explicit diagnostic compatibility data; contributors use the allocator instead of name-specific code exceptions.
// @evidence contracts/common.md#meaningful-documentation Native prose explains built-in stability and registration-order independence; separated tags follow documentation guidance.
// @evidenceExclude contracts/portability.md#os-neutral-implementation RuleCode maps rule names to diagnostic codes and touches no filesystem path or process.
// @evidence contracts/performance.md#efficient-algorithms A built-in or valid cached contributor is one keyed lookup plus name hashing, with a mutex for contributors. Rebuild scans all file/project registrations, then Allocate validates f frozen entries, sorts n requested contributor names and examines p collision-probe slots: O(registry size+f+n log n+p) map/comparison operations plus name hashing bytes, with O(f+n) temporary entries. Allocate owns the only required sort.
// @evidence contracts/performance.md#reuse-equivalent-work The mutex-protected registered-set cache is reused until accepted file/project contributor registration marks it dirty. An unregistered lookup allocates an augmented temporary set without publishing its codes or clearing that dirty flag; its different membership is not equivalent to the registered set.
// @evidence contracts/performance.md#bound-retention-and-release-resources The process-wide table retains one code per distinct registered contributor name after rebuild and is replaced wholesale on membership invalidation; registrations have no public unregister or cardinality cap. Temporary unknown-name assignments are not retained, and the mutex is released by defer on return or allocation panic.
func RuleCode(name string) int32 { return registered.code(name) }

func (r *ruleRegistry) code(name string) int32 {
  if code, exists := builtInRuleCodes[name]; exists {
    return code
  }

  r.codes.mu.Lock()
  defer r.codes.mu.Unlock()
  _, isFileRule := r.rules[name]
  _, isProjectRule := r.projects[name]
  isRegistered := isFileRule || isProjectRule
  if !r.codes.stale && isRegistered {
    if code, exists := r.codes.byName[name]; exists {
      return code
    }
  }

  names := make([]string, 0, len(r.rules)+1)
  for registeredName := range r.rules {
    if _, builtIn := builtInRuleCodes[registeredName]; !builtIn {
      names = append(names, registeredName)
    }
  }
  for registeredName := range r.projects {
    if _, builtIn := builtInRuleCodes[registeredName]; !builtIn {
      names = append(names, registeredName)
    }
  }
  if !isRegistered {
    names = append(names, name)
  }
  assigned, err := rulecode.Allocate(builtInRuleCodes, names)
  if err != nil {
    panic(fmt.Sprintf("@ttsc/lint: allocate diagnostic code for %q: %v", name, err))
  }

  if !isRegistered {
    return assigned[name]
  }

  r.codes.byName = make(map[string]int32, len(names))
  for _, registeredName := range names {
    _, fileRule := r.rules[registeredName]
    _, projectRule := r.projects[registeredName]
    if fileRule || projectRule {
      r.codes.byName[registeredName] = assigned[registeredName]
    }
  }
  r.codes.stale = false
  return assigned[name]
}

// ruleCode is the internal alias used by native diagnostic construction.
func ruleCode(name string) int32 { return RuleCode(name) }
