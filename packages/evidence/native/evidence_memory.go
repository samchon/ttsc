package evidence

// evidenceMemory is what the graph remembers of schemas and documents from one
// Check to the next.
//
// The registered rule owns the memory of its process, and a unit test hands its
// own to the rule it builds. The zero value remembers nothing.
//
// This is the rule's own state, not the project state the host publishes. The
// `@ttsc/lint` contributor contract forbids caching a `SetState` value across
// Program cycles because the host owns that wrapper's lifetime; nothing there
// governs memory a rule keeps for itself, and the parallel walk never reaches
// this because a project rule runs before any file rule. The mutexes of its
// caches are not for that walk — they are because a resident host may hold
// several projects at once, and paying for a lock on a path that skips a
// process spawn is not a trade worth thinking about.
//
// The entries live as long as the process does. Both hosts that reuse them are
// line-protocol loops in one process, so exit disposes them; the contributor API
// exposes no earlier disposal hook, which is why each cache has a bound.
type evidenceMemory struct {
  // schemas holds parse outcomes by schema content.
  schemas *prismaCache

  // scans holds what the locator found in one text of one file, so an edit
  // elsewhere scans no schema again.
  scans *prismaScanCache

  // documents holds normalization outcomes by document content.
  documents *swaggerCache

  // remotes holds a URL's operations for the process lifetime, keyed by the
  // address rather than by content, within the same entry bound as documents: a
  // session reading more distinct URLs than the bound fetches the oldest again.
  //
  // A remote document has no key without fetching it, so it cannot be
  // revalidated the way a local file is. The choice is therefore not "cache or
  // revalidate" but "fetch once or fetch forever", and a resident session that
  // refetched on every rebuild would put a network round trip on the edit loop —
  // and make an editor depend on connectivity to report anything at all.
  //
  // The freshness this gives up is real and bounded by the process: a served
  // document that changes mid-session is not seen until the session restarts. A
  // one-shot `ttsc check` is a fresh process, so it always fetches.
  //
  // **A rejection is never remembered here.** The key is the address, so nothing
  // an author can do would clear it — one refused connection would poison the
  // URL for the whole session with no edit able to invalidate the entry. Failure
  // stays per-evaluation, which is also what makes a transient outage
  // recoverable without restarting the editor.
  remotes *swaggerCache
}

func newEvidenceMemory() evidenceMemory {
  return evidenceMemory{
    schemas:   newPrismaCache(),
    scans:     newPrismaScanCache(prismaScanCacheLimit),
    documents: newSwaggerCache(),
    remotes:   newSwaggerCache(),
  }
}
