package evidence

// evidenceMemory owns all cross-cycle caches of one graphRule instance.
//
// The registered rule owns the memory of its process, and a unit test hands its
// own to the rule it builds. The zero value remembers nothing and runs cleanly
// without touching any shared global state.
//
// This is the rule's own state, not the project state the host publishes. The
// `@ttsc/lint` contributor contract forbids caching a `SetState` value across
// Program cycles because the host owns that wrapper's lifetime; nothing there
// governs memory a rule keeps for itself, and the parallel walk never reaches
// this because a project rule runs before any file rule. The mutexes of its
// caches are not for that walk — they are because a resident host may hold
// several projects at once, and paying for a lock on a path that skips a
// process spawn or full AST walk is not a trade worth thinking about.
//
// The entries live as long as the process does. Both hosts that reuse them are
// line-protocol loops in one process, so exit disposes them; the contributor API
// exposes no earlier disposal hook, which is why each cache has a bound.
type evidenceMemory struct {
  // rounds counts the passes this graphRule makes over its projects.
  rounds *checkRounds

  // configs holds decoded graph configurations by raw JSON options.
  configs *graphConfigCache

  // evaluations holds latest graph evaluation diagnostics and proofs per project.
  evaluations *graphEvalCache

  // typescript holds two-generation Program TypeScript inventories per project.
  typescript *typeScriptInventoryCache

  // diskTypeScript holds parsed disk TypeScript inventories by parse key and digest.
  diskTypeScript *diskTypeScriptInventoryCache

  // markdown holds scanned Markdown inventories by address and content digest.
  markdown *markdownInventoryCache

  // schemas holds parse outcomes by schema content.
  schemas *prismaCache

  // scans holds what the locator found in one text of one file, so an edit
  // elsewhere scans no schema again.
  scans *prismaScanCache

  // documents holds normalization outcomes by document content.
  documents *swaggerCache

  // remotes holds a URL's operations for the process lifetime, keyed by the
  // address rather than by content, within the same bound as documents: a URL
  // that several rounds did not read may be fetched again.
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
  rounds := &checkRounds{}
  return evidenceMemory{
    rounds:         rounds,
    configs:        newGraphConfigCache(rounds),
    evaluations:    newGraphEvalCache(rounds),
    typescript:     newTypeScriptInventoryCache(rounds),
    diskTypeScript: newDiskTypeScriptInventoryCache(rounds),
    markdown:       newMarkdownInventoryCache(rounds),
    schemas:        newPrismaCache(rounds),
    scans:          newPrismaScanCache(prismaScanCacheLimit, rounds),
    documents:      newSwaggerCache(rounds),
    remotes:        newSwaggerCache(rounds),
  }
}
