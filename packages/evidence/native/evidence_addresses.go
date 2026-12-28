package evidence

// evidenceAddresses holds the units of every reference by the text that a
// citation can write for them.
type evidenceAddresses struct {
  // units holds the scopes of the references by address and then by ID.
  units map[string]map[string]*evidenceUnit
  // markdown holds the Markdown scopes by their own target.
  markdown map[string]map[string]*evidenceUnit
  // hidden holds the units that a documentation tag withdrew. A citation that
  // lands here found a real declaration and must be told that the tag is why the
  // target is not evidence. An unresolved target would send the author looking
  // for a typo.
  hidden map[string]*evidenceUnit
}

func indexEvidenceAddresses(states []claimState) evidenceAddresses {
  addresses := evidenceAddresses{
    units:    map[string]map[string]*evidenceUnit{},
    markdown: map[string]map[string]*evidenceUnit{},
    hidden:   map[string]*evidenceUnit{},
  }
  file := func(index map[string]map[string]*evidenceUnit, address string, unit *evidenceUnit) {
    if index[address] == nil {
      index[address] = map[string]*evidenceUnit{}
    }
    index[address][unit.ID] = unit
  }
  for _, state := range states {
    for _, reference := range state.References {
      for _, unit := range reference.Hidden {
        addresses.hidden[unit.Target] = unit
        for _, alias := range unit.Aliases {
          addresses.hidden[alias] = unit
        }
      }
      for _, unit := range reference.Scopes {
        file(addresses.units, unit.Target, unit)
        for _, alias := range unit.Aliases {
          file(addresses.units, alias, unit)
        }
        if unit.Type == artifactMarkdown {
          file(addresses.markdown, unit.Target, unit)
        }
      }
    }
  }
  return addresses
}

// resolve returns the ID of the unit that a plain target names, or the problem
// to report. Both are empty when a failed reference may hold the unit.
func (addresses evidenceAddresses) resolve(cited *citation, context string) (string, string) {
  declaration := cited.declaration
  if declaration.Type == artifactTypeScript && addresses.namesSymbol(declaration.Target) {
    return "", "Unbraced TypeScript evidence target '" + declaration.Target + "' at " + declaration.location() + " for " + context + ": a target naming a symbol is now written as an inline link, so the citing module's import is what resolves it. Write '@" + string(declaration.Tag) + " {@link " + declaration.Target + "} <reason>' and import the symbol; 'import type' is enough."
  }
  candidates := addresses.candidates(declaration.Target)
  // The address map is built from every claim at once, so a claim that addresses
  // code only through a file-qualified link, such as a Markdown claim, could
  // still land on a symbol of another claim's TypeScript reference through a
  // plain token. That would resolve silently and make repository-wide name
  // uniqueness load-bearing. Refusing it here rather than scoping the whole map
  // keeps resolution global for the artifacts that are addressed by path, where a
  // shared map costs nothing.
  if declaration.Type != artifactTypeScript {
    addressable, code := splitCodeCandidates(candidates)
    if len(addressable) == 0 && len(code) != 0 {
      return "", "Code evidence target '" + declaration.Target + "' at " + declaration.location() + " for " + context + ": an unqualified symbol has no module identity in this artifact. In Markdown, write '@link <file.ts>#<Accessor> <reason>' using a path relative to this document. Otherwise move the citation to a TypeScript claim."
    }
    candidates = addressable
  }
  switch len(candidates) {
  case 0:
    // A failed reference population may contain the target. Absence from the
    // partial address map proves nothing until that population is healthy again,
    // and its loader has already named the repair.
    if declarationResolutionUncertain(cited.owners) {
      return "", ""
    }
    if hidden := addresses.hidden[declaration.Target]; hidden != nil {
      return "", hiddenTargetProblem(declaration, hidden, context)
    }
    return "", "Unresolved evidence target '" + declaration.Target + "' at " + declaration.location() + " for " + context + ": no configured source materializes that evidence unit. Correct the target, make one of the named references select the source unit this claim actually uses, or remove the tag when this host does not answer for that target." + untrueTagWarning
  case 1:
    return firstUnit(candidates).ID, ""
  default:
    return "", "Ambiguous evidence target '" + declaration.Target + "' at " + declaration.location() + " for " + context + ": it matches " + describeUnits(candidates) + ". Rename or qualify the source symbols so the target has exactly one meaning."
  }
}

// namesSymbol reports whether an unbraced target names a symbol.
//
// The migration diagnostic has to be told apart from an ordinary typo, and the
// signal is that the same spelling still materializes as a TypeScript unit
// somewhere in the configured graph. A Markdown path or a Swagger operation
// never does, so neither is mistaken for a symbol that lost its braces.
func (addresses evidenceAddresses) namesSymbol(target string) bool {
  if len(addresses.markdown[target]) != 0 {
    return false
  }
  for _, unit := range addresses.units[target] {
    if unit.Type == artifactTypeScript {
      return true
    }
  }
  return false
}

func (addresses evidenceAddresses) candidates(target string) map[string]*evidenceUnit {
  candidates := map[string]*evidenceUnit{}
  for id, unit := range addresses.units[target] {
    candidates[id] = unit
  }
  if normalized := normalizeMarkdownTarget(target); normalized != target {
    for id, unit := range addresses.markdown[normalized] {
      candidates[id] = unit
    }
  }
  return candidates
}

// splitCodeCandidates separates the units a non-TypeScript claim may address
// from the ones only an inline link can reach.
//
// Both halves are returned because the caller has to tell "this target names
// something else entirely" from "this target names a symbol, and that is the
// problem". Reporting the second as an unresolved target would be true and
// useless: the unit exists, and nothing in the message would say why naming it
// here cannot work.
func splitCodeCandidates(
  candidates map[string]*evidenceUnit,
) (map[string]*evidenceUnit, map[string]*evidenceUnit) {
  addressable := map[string]*evidenceUnit{}
  code := map[string]*evidenceUnit{}
  for id, unit := range candidates {
    if unit.Type == artifactTypeScript {
      code[id] = unit
      continue
    }
    addressable[id] = unit
  }
  return addressable, code
}
