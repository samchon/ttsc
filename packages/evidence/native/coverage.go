package evidence

import (
  "slices"
  "strings"
)

// claimCoverage is what the references of one claim share while they are judged.
type claimCoverage struct {
  state     claimState
  citations citationIndex
  loader    *typeScriptLoader
  // hosts holds the IDs of the selected hosts, and reviews the reviews of the
  // claim. Both are built on first use, so a claim whose references ask for
  // neither pays nothing.
  hosts   map[string]bool
  reviews *reviewLedger
}

// coverClaim judges the obligations of one claim, and records on each citation
// what became of it there.
func coverClaim(state claimState, citations citationIndex, loader *typeScriptLoader) graphDiagnostics {
  problems := graphDiagnostics{}
  if len(state.Paths) == 0 {
    return problems
  }
  if !state.Healthy {
    citations.doubt(state.Declarations)
  }
  claim := &claimCoverage{state: state, citations: citations, loader: loader}
  for _, reference := range state.References {
    if !reference.Healthy {
      citations.doubt(state.Declarations)
    }
    // An empty population ends the reference, for every policy alike.
    //
    // The materializer has already reported why the population is empty. Under
    // singleEvidencePerSymbol a judgement here would add one message per host,
    // each asking for a citation of a unit that does not exist. Nothing else is
    // lost by leaving early, because every other diagnostic reaches a declaration
    // through UnitsByScope, which an empty population leaves empty.
    if len(reference.Units) == 0 {
      continue
    }
    coverage := newReferenceCoverage(claim, reference)
    for _, declaration := range state.Declarations {
      coverage.judge(declaration)
    }
    // Health alone gates what the reference still owes.
    if state.Healthy && reference.Healthy {
      coverage.close()
    }
    problems = append(problems, coverage.problems...)
  }
  return problems
}

func (claim *claimCoverage) selects(hostID string) bool {
  if claim.hosts == nil {
    claim.hosts = make(map[string]bool, len(claim.state.Hosts))
    for _, host := range claim.state.Hosts {
      claim.hosts[host.ID] = true
    }
  }
  return claim.hosts[hostID]
}

// hostUnit pairs a host with a unit or a scope.
type hostUnit struct {
  host string
  unit string
}

// referenceCoverage holds the acknowledgements of one reference by one claim.
//
// A checklist gives the obligation a host dimension, so its acknowledgements are
// kept per host. Outside a checklist one acknowledgement anywhere in the claim is
// the whole obligation, and the host of every key is empty.
type referenceCoverage struct {
  claim     *claimCoverage
  reference referenceState
  problems  graphDiagnostics
  scopes    map[string]*evidenceUnit
  // evidence and exclusions hold the first declaration that acknowledged a unit.
  evidence   map[hostUnit]*evidenceDeclaration
  exclusions map[hostUnit]*evidenceDeclaration
  // aggregated holds the units that a refused aggregate citation reached on a
  // host. They are not acknowledged, and they are not reported missing either:
  // the aggregate diagnostic already names them and the one repair that answers
  // both.
  aggregated map[hostUnit]bool
  // placed holds the first @evidence of a scope at one position in the source.
  placed map[hostUnit]*evidenceDeclaration
  // positive holds what the selected hosts cite, for the two policies that count
  // it. unitsOf and hostsOf are the counts.
  positive map[hostUnit]bool
  unitsOf  map[string]int
  hostsOf  map[string]int
  // reviewScopes spans the whole materialized population, so it is built once and
  // only when a citation needs it.
  reviewScopes *scopeIndex
}

func newReferenceCoverage(claim *claimCoverage, reference referenceState) *referenceCoverage {
  coverage := &referenceCoverage{
    claim:      claim,
    reference:  reference,
    scopes:     make(map[string]*evidenceUnit, len(reference.Scopes)),
    evidence:   map[hostUnit]*evidenceDeclaration{},
    exclusions: map[hostUnit]*evidenceDeclaration{},
    aggregated: map[hostUnit]bool{},
    placed:     map[hostUnit]*evidenceDeclaration{},
    positive:   map[hostUnit]bool{},
    unitsOf:    map[string]int{},
    hostsOf:    map[string]int{},
  }
  for _, scope := range reference.Scopes {
    coverage.scopes[scope.ID] = scope
  }
  return coverage
}

func (coverage *referenceCoverage) label() string {
  return claimLabel(coverage.claim.state.Spec) + " " + referenceLabel(coverage.reference.Spec)
}

func (coverage *referenceCoverage) report(messages ...string) {
  coverage.problems = coverage.problems.add(coverage.reference.Spec.Level, messages...)
}

// judge files one declaration under the units that it acknowledges here.
//
// Physical file ownership, resolved reference scope and host eligibility decide
// which overlapping claims a declaration belongs to. It may take part in several
// eligible obligations, but an ineligible overlap must not reject one already
// owned elsewhere. A refusal for its place is therefore recorded on the citation
// and reported once nothing has consumed the tag.
func (coverage *referenceCoverage) judge(declaration *evidenceDeclaration) {
  state, policy := coverage.claim.state, coverage.reference.Spec.Policy
  cited := coverage.claim.citations.byID[declaration.ID]
  covered := coverage.reference.UnitsByScope[cited.scopeID]
  if len(covered) == 0 {
    return
  }
  if declaration.Tag == tagExclude && state.OutsideCarrier[declaration.ID] {
    cited.outsideCarrier.add(coverage)
    cited.carriers = describePopulation(state.Spec.Base, state.Spec.ExclusionCarriers)
    return
  }
  if !declarationEligibleForClaim(declaration, state.Spec) {
    cited.outOfScope.add(coverage)
    return
  }
  cited.participates = true
  if !state.Healthy || !coverage.reference.Healthy {
    return
  }
  scope := coverage.scopes[cited.scopeID]
  if declaration.Tag == tagExclude && policy.NoExclude {
    coverage.report("Forbidden @evidenceExclude for '" + scope.Target + "' at " + declaration.location() + " in " + coverage.label() + ": noEvidenceExclude requires positive @evidence for this reference. Remove the exclusion and cite the target from a selected " + string(state.Spec.Type) + " host that answers for it." + untrueTagWarning)
    return
  }
  hosts := coverage.answeringHosts(declaration)
  if len(hosts) == 0 {
    cited.unhosted.add(coverage)
    return
  }
  cited.answers = true
  itemized := policy.Checklist && declaration.Tag == tagEvidence
  if itemized && !slices.ContainsFunc(covered, func(unit *evidenceUnit) bool { return unit.ID == scope.ID }) {
    coverage.refuseAggregate(declaration, scope, hosts, covered)
    return
  }
  if policy.RequireReview {
    coverage.review(declaration, scope)
  }
  if declaration.Tag == tagEvidence {
    coverage.place(declaration, scope)
    if policy.SingleEvidencePerSymbol || policy.UniqueEvidence {
      coverage.count(declaration, covered)
    }
  }
  // A checklist citation answers for the item it names and for nothing beneath
  // it. Refusing only the unselected ancestor above is not enough: under a
  // selector that admits an ancestor together with its descendants, as the default
  // one of Markdown does, one citation of a file would discharge every heading on
  // that host. `@evidenceExclude` keeps the subtree, because "none of this applies
  // here" is one decision however many items it covers.
  if itemized {
    covered = []*evidenceUnit{scope}
  }
  coverage.acknowledge(declaration, hosts, covered)
}

// answeringHosts lists the hosts whose acknowledgements a declaration writes.
//
// Under a checklist every acknowledgement is one host's answer, so a tag that
// speaks for no selected host answers nothing. Spreading it across the claim
// would let one tag discharge every item for every host: a Markdown heading
// without an anchor and a path with whitespace both report a selectable kind
// while naming no unit. Gathered exclusions are what `evidenceExcludeCarriers`
// exists for.
func (coverage *referenceCoverage) answeringHosts(declaration *evidenceDeclaration) []string {
  if !coverage.reference.Spec.Policy.Checklist {
    return []string{""}
  }
  hosts := []string{}
  for _, hostID := range declaration.SemanticHostIDs {
    if coverage.claim.selects(hostID) {
      hosts = append(hosts, hostID)
    }
  }
  return hosts
}

// refuseAggregate reports a checklist citation of a scope that is no item.
func (coverage *referenceCoverage) refuseAggregate(
  declaration *evidenceDeclaration,
  scope *evidenceUnit,
  hosts []string,
  covered []*evidenceUnit,
) {
  targets := make([]string, 0, len(covered))
  for _, unit := range covered {
    targets = append(targets, "'"+unit.Target+"'")
    for _, hostID := range hosts {
      coverage.aggregated[hostUnit{hostID, unit.ID}] = true
    }
  }
  // The exclusion alternative is offered only where this reference accepts one: a
  // checklist is the pairing `noEvidenceExclude` is allowed beside.
  repair := "Cite each item this host answers for, or write @evidenceExclude on this scope when none of it applies here."
  if coverage.reference.Spec.Policy.NoExclude {
    repair = "Cite each item this host answers for; this reference forbids @evidenceExclude."
  }
  coverage.report("Aggregate @evidence target '" + scope.Target + "' at " + declaration.location() + " in " + coverage.label() + ": this reference is a checklist, so a citation answers for the item it names, and this target names a scope containing " + decimal(len(covered)) + " item(s) (" + strings.Join(targets, ", ") + ") rather than one of them. " + repair + untrueTagWarning)
}

// review judges the review that an acknowledgement owes.
func (coverage *referenceCoverage) review(declaration *evidenceDeclaration, scope *evidenceUnit) {
  claim := coverage.claim
  if coverage.reviewScopes == nil {
    // Withdrawn units are absent from Population by construction, and the scope
    // composite still needs their identities so a member leaving the public
    // surface moves the fingerprint.
    coverage.reviewScopes = referenceReviewScopes(coverage.reference, claim.loader)
  }
  if claim.reviews == nil {
    claim.reviews = newReviewLedger(claim.state.Reviews)
  }
  coverage.report(reviewProblems(declaration, scope, coverage.reference, claim.state, coverage.reviewScopes, claim.reviews)...)
}

// place reports a second @evidence of one scope on one host.
func (coverage *referenceCoverage) place(declaration *evidenceDeclaration, scope *evidenceUnit) {
  if declaration.HostID == "" {
    return
  }
  key := hostUnit{declaration.HostID, scope.ID}
  if first := coverage.placed[key]; first != nil {
    coverage.report("Duplicate @evidence for '" + scope.Target + "' on the same host at " + declaration.location() + "; first declared at " + first.location() + ". Delete the repeated citation.")
    return
  }
  coverage.placed[key] = declaration
}

// count adds the units that a citation reaches to those of its selected hosts.
//
// It counts the whole selected subtree, which is the aggregate behavior a
// checklist takes away from a positive tag. `rejectChecklistConflicts` refuses
// both counting policies beside `checklist` at decode. Relaxing that refusal
// would restore the cascade here silently, so count only the cited item in the
// same change.
func (coverage *referenceCoverage) count(declaration *evidenceDeclaration, covered []*evidenceUnit) {
  for _, hostID := range declaration.SemanticHostIDs {
    if !coverage.claim.selects(hostID) {
      continue
    }
    for _, unit := range covered {
      key := hostUnit{hostID, unit.ID}
      if coverage.positive[key] {
        continue
      }
      coverage.positive[key] = true
      coverage.unitsOf[hostID]++
      coverage.hostsOf[unit.ID]++
    }
  }
}

// acknowledge files a declaration under each unit it answers for, and reports the
// first unit where it meets the opposite tag or a repeated exclusion.
func (coverage *referenceCoverage) acknowledge(
  declaration *evidenceDeclaration,
  hosts []string,
  answered []*evidenceUnit,
) {
  same, opposite := coverage.evidence, coverage.exclusions
  if declaration.Tag == tagExclude {
    same, opposite = opposite, same
  }
  type overlap struct {
    unit  *evidenceUnit
    first *evidenceDeclaration
  }
  var conflict, repeated overlap
  for _, unit := range answered {
    for _, hostID := range hosts {
      key := hostUnit{hostID, unit.ID}
      if first := opposite[key]; first != nil && conflict.unit == nil {
        conflict = overlap{unit, first}
      }
      first := same[key]
      if first == nil {
        same[key] = declaration
      } else if declaration.Tag == tagExclude && repeated.unit == nil {
        repeated = overlap{unit, first}
      }
    }
  }
  if conflict.unit != nil {
    evidence, exclusion := declaration, conflict.first
    if declaration.Tag == tagExclude {
      evidence, exclusion = exclusion, evidence
    }
    coverage.report("Conflicting acknowledgements for '" + conflict.unit.Target + "' in " + coverage.label() + ": @evidence at " + evidence.location() + " overlaps @evidenceExclude at " + exclusion.location() + ". Delete whichever of the two is untrue." + untrueTagWarning)
  }
  if repeated.unit != nil {
    coverage.report("Duplicate @evidenceExclude for '" + repeated.unit.Target + "' in " + coverage.label() + ": exclusion at " + declaration.location() + " overlaps exclusion at " + repeated.first.location() + ". Delete one of the two exclusions.")
  }
}

func (coverage *referenceCoverage) acknowledged(hostID string, unit *evidenceUnit) bool {
  key := hostUnit{hostID, unit.ID}
  return coverage.evidence[key] != nil || coverage.exclusions[key] != nil
}

// close reports what the reference still owes once every declaration is judged.
func (coverage *referenceCoverage) close() {
  state, policy := coverage.claim.state, coverage.reference.Spec.Policy
  if policy.SingleEvidencePerSymbol {
    for _, host := range state.Hosts {
      if count := coverage.unitsOf[host.ID]; count != 1 {
        coverage.report("Evidence host " + host.Readable + " at " + host.location() + " in " + coverage.label() + " cites " + decimal(count) + " distinct selected evidence unit(s); singleEvidencePerSymbol requires exactly 1. Keep positive @evidence citations on this semantic host to exactly one distinct unit: cite the one unit it answers for, or split the host so that each unit has a host of its own." + untrueTagWarning)
      }
    }
  }
  // A checklist answers coverage per host, and that answer subsumes the
  // population-wide one: an item no host acknowledged is reported on every host
  // that owes it. With no selected host there is nobody to report it on, so the
  // population-wide question is the only one left and stays.
  if policy.Checklist && len(state.Hosts) != 0 {
    coverage.closeChecklist()
  } else {
    coverage.closePopulation()
  }
  if policy.UniqueEvidence {
    for _, unit := range coverage.reference.Units {
      if count := coverage.hostsOf[unit.ID]; count > 1 {
        coverage.report("Evidence unit '" + unit.Target + "' (" + unit.Readable + " at " + unit.location() + ") in " + coverage.label() + " has " + decimal(count) + " distinct positive evidence host(s); uniqueEvidence allows at most 1. Keep the one selected " + string(state.Spec.Type) + " host that owns this unit and remove the other citation(s).")
      }
    }
  }
}

// closeChecklist reports the items that each selected host has not answered.
func (coverage *referenceCoverage) closeChecklist() {
  units := coverage.reference.Units
  // Doing the work is named before either tag. A repair offering only the two
  // tags frames an unmet item as a question of which tag to write.
  repair := "Do what each item requires and cite it with @evidence on this host, or write @evidenceExclude for an item that does not apply here." + untrueTagWarning
  if coverage.reference.Spec.Policy.NoExclude {
    repair = "Do what each item requires and cite it with @evidence on this host; this reference forbids @evidenceExclude." + untrueTagWarning
  }
  for _, host := range coverage.claim.state.Hosts {
    missing := []string{}
    for _, unit := range units {
      if !coverage.acknowledged(host.ID, unit) && !coverage.aggregated[hostUnit{host.ID, unit.ID}] {
        missing = append(missing, "'"+unit.Target+"'")
      }
    }
    if len(missing) != 0 {
      coverage.report("Evidence host " + host.Readable + " at " + host.location() + " in " + coverage.label() + " has not acknowledged " + decimal(len(missing)) + " of " + decimal(len(units)) + " checklist item(s): " + strings.Join(missing, ", ") + ". " + repair)
    }
  }
}

// closePopulation reports the units that no declaration of the claim answered.
func (coverage *referenceCoverage) closePopulation() {
  kind := string(coverage.claim.state.Spec.Type)
  // Building the host is named first because the other two hide it. A repair
  // offering only the two tags frames the whole problem as which tag to write, and
  // an unbuilt unit then leaves as an exclusion.
  repair := "Cite the artifact that answers for this unit with @evidence on a selected " + kind + " host, building that artifact first when none does, or write @evidenceExclude on an eligible carrier when nothing here owes it." + untrueTagWarning
  if coverage.reference.Spec.Policy.NoExclude {
    repair = "Cite the artifact that answers for this unit with @evidence on a selected " + kind + " host, building that artifact first when none does; this reference forbids @evidenceExclude." + untrueTagWarning
  }
  for _, unit := range coverage.reference.Units {
    if !coverage.acknowledged("", unit) {
      coverage.report("Missing acknowledgement for '" + unit.Target + "' (" + unit.Readable + " at " + unit.location() + ") in " + coverage.label() + ". " + repair)
    }
  }
}
