package evidence

import (
  "slices"
  "strings"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// evaluateEvidenceGraph judges the materialized claims in four steps. It indexes
// the addresses of their references, resolves what each declaration cites,
// judges the coverage of each reference, and reports the declarations that
// discharged no obligation.
func evaluateEvidenceGraph(states []claimState, loader *typeScriptLoader) graphDiagnostics {
  citations := collectCitations(states)
  problems := citations.resolve(states, loader)
  for _, state := range states {
    problems = append(problems, coverClaim(state, citations, loader)...)
  }
  return append(problems, citations.unused()...)
}

// citation is one declaration, the claims that hold it and what the steps of an
// evaluation found out about it.
type citation struct {
  declaration *evidenceDeclaration
  owners      []claimState
  // scopeID names the unit that the target resolved to; empty without one.
  scopeID string
  // participates reports that a reference selects the target and its claim
  // accepts this declaration as a carrier.
  participates bool
  // uncertain reports that a population which failed to load may hold what the
  // declaration answers.
  uncertain bool
  // answers reports that the declaration wrote at least one acknowledgement, or
  // was refused as an aggregate, which is that citation's own diagnostic. A tag
  // that noEvidenceExclude refused answers nothing, so it can still be reported
  // as unhosted where another reference is a checklist.
  answers bool
  // outOfScope collects the claims that select no host of the declaration.
  outOfScope refusals
  // outsideCarrier collects the claims whose evidenceExcludeCarriers leave the
  // file of the declaration out, and carriers describes the last of them.
  outsideCarrier refusals
  carriers       string
  // unhosted collects the checklists whose selected hosts the declaration does
  // not speak for. Whether that earns a diagnostic depends on every other
  // obligation the same declaration can discharge, so it is judged at the end.
  unhosted refusals
}

// refusals are the obligations that turned a declaration away for one reason.
type refusals struct {
  // severity is the strongest of the references.
  severity    rule.Severity
  obligations []string
  // selected holds the symbol kinds of the claims.
  selected symbolSet
}

func (refused *refusals) add(coverage *referenceCoverage) {
  refused.severity = max(refused.severity, coverage.reference.Spec.Level)
  refused.obligations = append(refused.obligations, coverage.label())
  if refused.selected == nil {
    refused.selected = symbolSet{}
  }
  for symbol := range coverage.claim.state.Spec.Symbols {
    refused.selected[symbol] = true
  }
}

// citationIndex holds each declaration of the claims once.
type citationIndex struct {
  byID map[string]*citation
  // ordered lists the citations by ID.
  ordered []*citation
}

func collectCitations(states []claimState) citationIndex {
  index := citationIndex{byID: map[string]*citation{}}
  for _, state := range states {
    for _, declaration := range state.Declarations {
      cited := index.byID[declaration.ID]
      if cited == nil {
        cited = &citation{}
        index.byID[declaration.ID] = cited
        index.ordered = append(index.ordered, cited)
      }
      cited.declaration = declaration
      // A claim holds each of its declarations once.
      cited.owners = append(cited.owners, state)
    }
  }
  slices.SortFunc(index.ordered, func(left, right *citation) int {
    return strings.Compare(left.declaration.ID, right.declaration.ID)
  })
  return index
}

// resolve finds the unit that each citation names.
func (index citationIndex) resolve(states []claimState, loader *typeScriptLoader) graphDiagnostics {
  problems := graphDiagnostics{}
  addresses := indexEvidenceAddresses(states)
  fileLinks := indexFileLinkClaims(states, loader)
  for _, cited := range index.ordered {
    declaration := cited.declaration
    context := declarationObligationContext(cited.owners)
    scopeID, problem := "", ""
    switch {
    case !declaration.valid():
      problem = "Malformed @" + string(declaration.Tag) + " declaration at " + declaration.location() + " for " + context + ": target and non-empty reason are mandatory. Write '@" + string(declaration.Tag) + " <target> <reason>'." + untrueTagWarning
    case isFileLinkTarget(declaration.Target):
      scopeID, problem = resolveFileLinkDeclaration(declaration, cited.owners, loader, fileLinks, context)
    case isInlineLinkTarget(declaration.Target):
      scopeID, problem = resolveInlineLinkDeclaration(declaration, loader, fileLinks, states, context)
    default:
      scopeID, problem = addresses.resolve(cited, context)
    }
    if problem != "" {
      problems = problems.add(ownerSeverity(cited.owners), problem)
      continue
    }
    cited.scopeID = scopeID
  }
  return problems
}

// doubt marks declarations whose participation a failed population leaves open.
func (index citationIndex) doubt(declarations []*evidenceDeclaration) {
  for _, declaration := range declarations {
    index.byID[declaration.ID].uncertain = true
  }
}

// unused reports the resolved declarations that discharged no obligation.
func (index citationIndex) unused() graphDiagnostics {
  problems := graphDiagnostics{}
  for _, cited := range index.ordered {
    if cited.scopeID == "" {
      continue
    }
    declaration := cited.declaration
    // The unhosted report sits outside the participation guard, because the
    // checklist that recorded it also marked this declaration as participating
    // the moment it admitted the tag as eligible. Participation says some claim
    // owns the tag; only `answers` says an obligation consumed it, and
    // `uncertain` withholds the report when a failed loader makes consumption
    // unknowable.
    if refused := cited.unhosted; len(refused.obligations) != 0 && !cited.answers && !cited.uncertain {
      problems = problems.add(
        refused.severity,
        "Unhosted @"+string(declaration.Tag)+" at "+declaration.location()+" for "+strings.Join(refused.obligations, "; ")+", target '"+displayTarget(declaration.Target)+"': a checklist acknowledgement answers for one selected host of its claim, and this declaration sits on no selected host and discharges no other obligation. Move the tag onto a host of a selected kind ("+refused.selected.names()+") in a claim that owes it."+untrueTagWarning,
      )
    }
    if cited.participates {
      continue
    }
    if refused := cited.outsideCarrier; len(refused.obligations) != 0 {
      problems = problems.add(
        refused.severity,
        "Misplaced @evidenceExclude at "+declaration.location()+" for "+strings.Join(refused.obligations, "; ")+", target '"+displayTarget(declaration.Target)+"': evidenceExcludeCarriers confines this claim's exclusions to "+cited.carriers+". Move the tag there, or delete it and build what the target requires of this claim."+untrueTagWarning,
      )
      continue
    }
    if refused := cited.outOfScope; len(refused.obligations) != 0 {
      problems = problems.add(refused.severity, outOfScopeProblem(declaration, refused))
      continue
    }
    // A failed loader makes non-participation unknowable. Its direct diagnostic
    // is the repair path; a ghost finding here would derive a second claim from
    // an incomplete graph.
    if cited.uncertain {
      continue
    }
    problems = problems.add(
      ownerSeverity(cited.owners),
      "Non-participating @"+string(declaration.Tag)+" target '"+displayTarget(declaration.Target)+"' at "+declaration.location()+" for "+declarationObligationContext(cited.owners)+": the target resolves, but none of this declaration's configured references selects it. Correct the target or reference, or move the tag to an eligible host or exclusion carrier in the claim that owes it; a resolving tag must discharge at least one obligation."+untrueTagWarning,
    )
  }
  return problems
}

func outOfScopeProblem(declaration *evidenceDeclaration, refused refusals) string {
  host := declaration.Hosts.names()
  if len(declaration.Hosts) == 0 {
    host = "unsupported or non-exported declaration"
  }
  where := declaration.location() + " for " + strings.Join(refused.obligations, "; ") + ", target '" + displayTarget(declaration.Target) + "': "
  if declaration.Tag != tagExclude {
    return "Out-of-scope @" + string(declaration.Tag) + " host at " + where + "host kind '" + host + "' is not selected (" + refused.selected.names() + ") by any of these claim obligations. Move the declaration to a selected host, or widen the claim symbol selector only when it genuinely owns this target." + untrueTagWarning
  }
  // The carriers differ by artifact kind, so the repair names only the ones this
  // kind has: an unattached run exists in Prisma schemas alone.
  repair := "Move the exclusion onto a selected host of the claim."
  switch declaration.Type {
  case artifactTypeScript:
    repair = "Move the exclusion onto a supported public export in a matching claim file."
  case artifactPrisma:
    repair = "Move the exclusion onto a selected model, column, or relation, or into a top-level unattached '///' run in a matching claim file."
  }
  return "Out-of-scope @evidenceExclude carrier at " + where + "'" + host + "' is not an eligible exclusion carrier in these matching claim files. " + repair + untrueTagWarning
}
