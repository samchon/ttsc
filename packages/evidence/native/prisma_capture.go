package evidence

import (
  "crypto/sha256"
  "slices"
  "sync/atomic"
)

// prismaCapture owns the walks, the schema files and the parse of one Check.
//
// A Check asks for Prisma populations more than once, because a Prisma claim
// has to be materialized before it is known to be active. Every request reads
// the same bytes here, and one that needs no file beyond a schema already
// parsed takes its models from that parse.
type prismaCapture struct {
  inputs evidenceInputReader
  // scans remembers the scans of earlier Checks; nil remembers none.
  scans *prismaScanCache
  files map[string]prismaCapturedFile
  // parsed holds the files of the accepted schema, which outcome describes.
  parsed  []string
  outcome prismaSetOutcome
  // rejected is set while the last schema asked for is one the parser refused.
  rejected bool
  // failure is why the loader gave no answer. The same process would fail
  // again within one Check.
  failure string
  // listings holds the last walk of each base, by its directory and by the
  // spelling its messages use.
  listings map[[2]string]prismaCapturedListing
}

type prismaCapturedListing struct {
  prismaListing
  globs map[string]bool
}

// list walks a base once for every request that selects no more of it. The
// first request of a Check takes the claims with their references, and each
// later one takes a part of them, which its own globs filter out.
func (capture *prismaCapture) list(base populationBase, globs populationGlobs) prismaListing {
  key := [2]string{base.Absolute, base.Declared}
  if known, walked := capture.listings[key]; walked && !slices.ContainsFunc(globs, func(files globSet) bool {
    return !known.globs[files.key()]
  }) {
    return known.prismaListing
  }
  listing := prismaCapturedListing{prismaListing: listPrismaBase(base, globs), globs: map[string]bool{}}
  for _, files := range globs {
    listing.globs[files.key()] = true
  }
  if capture.listings == nil {
    capture.listings = map[[2]string]prismaCapturedListing{}
  }
  capture.listings[key] = listing
  return listing.prismaListing
}

// provesClaims reports whether the text of a refused schema alone shows that
// every given claim is active. inventories are those of the refused load.
//
// The parser says nothing about a part of a schema it refuses. A model written
// in a file of a claim still settles that claim: parsed alone, the files either
// hold that unit or are refused as well, and a refused population is active.
// Nothing else can be read from the text. A block may be a model by its look
// only, whether a member is a column or a relation depends on other blocks, and
// files without a model may be the ones the parser refused.
func (capture *prismaCapture) provesClaims(claims graphConfig, inventories map[string]*artifactInventory) bool {
  if !capture.rejected {
    return false
  }
  for _, claim := range claims.Claims {
    if !claim.Symbols.contains("model") || !slices.ContainsFunc(matchingInventoryPaths(inventories, claim.Base, claim.Files), func(key string) bool {
      source := inventories[key].Path
      file, captured := capture.files[source]
      return captured && file.err == nil && capture.scans.scan(source, file).publishesModel()
    }) {
      return false
    }
  }
  return true
}

// publishesModel reports whether the file writes a model or view, and no tag
// that could withdraw it.
func (scan prismaFileScan) publishesModel() bool {
  return scan.Models && !slices.ContainsFunc(scan.Comments, func(run prismaCommentRun) bool {
    return commentHidingTag(run.Body) != ""
  })
}

type prismaCapturedFile struct {
  content []byte
  digest  [32]byte
  err     error
}

func newPrismaCapture(inputs evidenceInputReader) *prismaCapture {
  return &prismaCapture{inputs: inputs}
}

// prismaCaptureOf returns the capture a caller shares, or one of its own.
func prismaCaptureOf(captures []*prismaCapture, inputs evidenceInputReader) *prismaCapture {
  if len(captures) != 0 && captures[0] != nil {
    return captures[0]
  }
  return newPrismaCapture(inputs)
}

// read returns one schema file, and its first failure as well.
func (capture *prismaCapture) read(root string, source string) prismaCapturedFile {
  if file, known := capture.files[source]; known {
    return file
  }
  file := prismaCapturedFile{}
  file.content, file.err = capture.inputs.ReadFile(resolveProjectPath(root, source))
  if file.err == nil {
    file.digest = sha256.Sum256(file.content)
  }
  if capture.files == nil {
    capture.files = map[string]prismaCapturedFile{}
  }
  capture.files[source] = file
  return file
}

// accept keeps the models of a schema the parser took. A refused schema says
// nothing about a part of it.
func (capture *prismaCapture) accept(sources []string, outcome prismaSetOutcome) {
  capture.rejected = outcome.Rejected
  if !outcome.Rejected {
    capture.parsed, capture.outcome = sources, outcome
  }
}

// covers reports whether the accepted schema holds every given file.
func (capture *prismaCapture) covers(sources []string) bool {
  if len(capture.parsed) == 0 {
    return false
  }
  held := map[string]bool{}
  for _, source := range capture.parsed {
    held[source] = true
  }
  for _, source := range sources {
    if !held[source] {
      return false
    }
  }
  return true
}

// prismaScanCacheLimit bounds the schema files whose scan a resident host keeps.
const prismaScanCacheLimit = 512

type prismaScanKey struct {
  source string
  digest [32]byte
}

type prismaScanEntry struct {
  key  prismaScanKey
  scan prismaFileScan
}

type prismaScanCache struct {
  lruCache[prismaScanKey, *prismaScanEntry]
  // scans counts the files that were scanned.
  scans atomic.Int64
}

func newPrismaScanCache(limit int) *prismaScanCache {
  return &prismaScanCache{
    lruCache: newLRUCache(limit, prismaScanCacheLimit, func(entry *prismaScanEntry) prismaScanKey {
      return entry.key
    }),
  }
}

// scan returns the immutable scan of one captured file.
func (cache *prismaScanCache) scan(source string, file prismaCapturedFile) prismaFileScan {
  if cache == nil {
    return scanPrismaFile(source, string(file.content), map[string]prismaLocation{})
  }
  key := prismaScanKey{source: source, digest: file.digest}
  if entry, hit := cache.get(key); hit {
    return entry.scan
  }
  cache.scans.Add(1)
  return cache.putIfAbsent(key, &prismaScanEntry{
    key:  key,
    scan: scanPrismaFile(source, string(file.content), map[string]prismaLocation{}),
  }).scan
}
