package evidence

import "strings"

// reviewProblems judges one acknowledgement against the review it owes.
//
// The review is found by host and target rather than resolved again. A citation
// and its review spell one address, so resolving the review separately would let
// it answer a scope its citation does not name, and would report an unresolved
// target for a tag whose only job is to annotate one that already resolved.
//
// Three states are reported and they are mutually exclusive, because each repair
// subsumes the one after it: without a review there is nothing to carry a
// fingerprint, and without a fingerprint there is nothing to compare. Every
// message states the expected value, because completions cannot: the host
// publishes a rule's corpus only on a cycle where the rule reports nothing, and
// a stale fingerprint is a report.
func reviewProblems(
  declaration *evidenceDeclaration,
  scope *evidenceUnit,
  reference referenceState,
  state claimState,
  scopes *scopeIndex,
  reviews *reviewLedger,
) []string {
  // The complete population is what the digest walks, never Units or Scopes.
  // Both of those are narrowed by this reference's `symbol` selector, so an
  // unselected descendant is absent from each: a Markdown reference selecting
  // only `h2` would fingerprint a cited section without the H3 bodies inside it,
  // and a review of it would never expire however much of that subtree was
  // rewritten. Worse, two references over one scope under different selectors
  // would then expect two different digests from a tag that carries exactly one
  // fingerprint token, and no value an author could write would satisfy both.
  expected := scopes.fingerprint(scope.ID)
  where := " at " + declaration.location() + " in " +
    claimLabel(state.Spec) + " " + referenceLabel(reference.Spec)
  // Every message names the review tag that answers for *this* acknowledgement.
  // A generic `@evidenceReview` in the repair would send the author of an
  // exclusion to write the tag that does not answer it, which is the one mistake
  // the split into two tags exists to prevent.
  marker := reviewMarkerFor(declaration.Tag)
  review := reviews.find(declaration)
  if review == nil {
    return []string{
      "Unreviewed @" + string(declaration.Tag) + " for '" + displayTarget(declaration.Target) + "'" + where +
        ": requireReview asks what was verified, which the reason does not answer. Add '" + marker + " " +
        displayTarget(declaration.Target) + " #" + expected + " <what you checked>' to the same documentation block, or correct this host when what you checked did not hold. " + reviewExample(declaration.Tag) + untrueReviewWarning,
    }
  }
  if review.Fingerprint == "" {
    return []string{
      "Unfingerprinted " + marker + " for '" + displayTarget(declaration.Target) + "'" + where +
        ": the review states what was checked and does not name the fingerprint of what it checked, so it can never expire. Write '" +
        marker + " " + displayTarget(declaration.Target) + " #" + expected + " " + firstReviewWords(review.Description) + "'." + untrueReviewWarning,
    }
  }
  if review.Fingerprint != expected {
    return []string{
      "Stale " + marker + " for '" + displayTarget(declaration.Target) + "'" + where +
        ": the review names '#" + review.Fingerprint + "' and that scope now digests to '#" + expected +
        "'. The cited content changed after this review was written. Read it again and replace the review, including the new fingerprint, or correct this host when the change means it no longer answers for that target." + untrueReviewWarning,
    }
  }
  return nil
}

// reviewLedger indexes a claim's reviews by the identity they were written on.
//
// Two properties are load-bearing and neither is obvious.
//
// The index side reads every ledger key from the review's SemanticHostIDs. On
// graph hosts these are semantic identities, so the two halves of a merged
// identity share a key. Indexing by their distinct source positions instead
// refused a review written on `namespace I` for a citation on `interface I`,
// which is placement the graph elsewhere calls not worth a diagnostic and which
// `evidence/review` accepts. An unattached Prisma review has no graph identity,
// so it stores its synthetic file-position key in SemanticHostIDs instead.
//
// The lookup side normally reads the declaration's SemanticHostIDs. The
// declaration from that Prisma run is asymmetric: it leaves them empty and
// carries the file position in HostID, so `find` falls back there. Only lookup
// needs a separate source-position field; the review-side fallback described no
// producer. `model.go` states both field contracts.
//
// It is built once per claim rather than scanned per citation. A linear search
// over every review, for every declaration, for every reference, is cubic in the
// three things a large project has most of.
type reviewLedger struct {
  byHostAndTarget map[string]*evidenceReview
}

func newReviewLedger(reviews []*evidenceReview) *reviewLedger {
  ledger := &reviewLedger{
    byHostAndTarget: make(map[string]*evidenceReview, len(reviews)),
  }
  for _, review := range reviews {
    for _, hostID := range review.SemanticHostIDs {
      key := reviewLedgerKey(hostID, review.Reviews, review.Target)
      if ledger.byHostAndTarget[key] == nil {
        ledger.byHostAndTarget[key] = review
      }
    }
  }
  return ledger
}

// find locates the review bound to one declaration's identity and target.
//
// The position fallback is declaration-only. A Prisma file-level exclusion is
// a valid carrier without a semantic graph host, while the review parsed from
// the same unattached run carries the file position as a synthetic ledger key.
// Dropping this fallback makes that exclusion impossible to review.
func (ledger *reviewLedger) find(
  declaration *evidenceDeclaration,
) *evidenceReview {
  hostIDs := declaration.SemanticHostIDs
  if len(hostIDs) == 0 && declaration.HostID != "" {
    hostIDs = []string{declaration.HostID}
  }
  for _, hostID := range hostIDs {
    key := reviewLedgerKey(hostID, declaration.Tag, declaration.Target)
    if review := ledger.byHostAndTarget[key]; review != nil {
      return review
    }
  }
  return nil
}

// reviewLedgerKey composes the one key both sides of the ledger use.
//
// Spelled once rather than at each site. The acknowledgement kind is part of it,
// because verifying a citation and verifying an exclusion are opposite questions
// and a review of one must never be found for the other; two independent
// three-part spellings would agree only by inspection, and the day they stop
// agreeing every review silently stops matching.
func reviewLedgerKey(hostID string, tag tagKind, target string) string {
  return hostID + "\x00" + reviewKey(tag, target)
}

// firstReviewWords echoes enough of a description to show where it goes.
func firstReviewWords(description string) string {
  words := strings.Fields(description)
  if len(words) == 0 {
    return "<what you checked>"
  }
  if len(words) > 6 {
    words = append(words[:6], "...")
  }
  return strings.Join(words, " ")
}
