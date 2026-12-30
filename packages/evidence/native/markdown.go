package evidence

import (
  "io/fs"
  "path/filepath"
  "regexp"
  "sort"
  "strings"
  "unicode"
)

var explicitAnchorPattern = regexp.MustCompile(`\s*\{#([A-Za-z0-9][A-Za-z0-9._:-]*)\}\s*$`)

// loadMarkdownInventories reads every configured Markdown population, once per
// distinct base.
//
// One walk per base rather than one walk for the project, because a population
// that declares a root sits outside the tree the project walk covers — and a
// walk that started high enough to cover both would descend through everything
// between them. Two populations sharing a base share one walk, so the cost
// tracks the roots an author declared rather than the populations they wrote.
func loadMarkdownInventories(
  config graphConfig,
  capture *markdownCapture,
) (map[string]*artifactInventory, graphDiagnostics) {
  inventories := map[string]*artifactInventory{}
  problems := graphDiagnostics{}
  for _, base := range configuredBases(config, artifactMarkdown) {
    problems = append(
      problems,
      loadMarkdownBase(base, config, inventories, capture)...,
    )
  }
  return inventories, problems
}

func loadMarkdownBase(
  base populationBase,
  config graphConfig,
  inventories map[string]*artifactInventory,
  capture *markdownCapture,
) graphDiagnostics {
  problems := graphDiagnostics{}
  severity := populationSeverity(config, artifactMarkdown, base, "", "*", false)
  from, problem := capture.resolve(base)
  if problem != "" {
    recordPopulationFailure(inventories, artifactMarkdown, base)
    return problems.add(severity, problem)
  }
  globs := configuredGlobs(config, artifactMarkdown, base)
  project := func(relative string, inventory *artifactInventory, readErr error) {
    address := base.addressOf(relative)
    inventories[address.Key] = inventory
    if readErr != nil {
      problems = problems.add(populationSeverity(config, artifactMarkdown, base, relative, "*", false),
        "Evidence graph could not read Markdown file '"+address.Display+"': "+causeText(readErr)+". Fix filesystem access or exclude the file from configured globs.",
      )
      return
    }
    for _, inventoryProblem := range inventory.Problems {
      if selectedByMarkdownPopulation(config, base, relative, inventoryProblem.Symbol) {
        problems = problems.add(populationSeverity(config, artifactMarkdown, base, relative, inventoryProblem.Symbol, false), inventoryProblem.Message)
      }
    }
    // Unreadable tags concern the selected file, independently of its symbols
    // or health. They retain the same phase-specific file severity.
    if len(inventory.Unreadable) != 0 {
      problems = problems.add(populationSeverity(config, artifactMarkdown, base, relative, "*", false), inventory.Unreadable...)
    }
  }
  err := capture.walk(base, from, globs, func(current string, entry fs.DirEntry, walkErr error) error {
    if walkErr != nil {
      // The walk root belongs to its population by construction, so a failure
      // to list it is a failure of the population and is never decided by what
      // the globs happen to select. The relevance test below answers for an
      // entry inside the base, and it answers for the base itself only by
      // accident: its base-relative path is ".", which `couldMatchDescendant`
      // calls true under a pattern opening with `**` and false under one
      // opening with a segment. So the one failure that empties the whole
      // population was reported or discarded by the shape of the globs. The
      // success branch already exempts the base; this is that exemption on the
      // error side.
      //
      // Returning the error ends the walk and carries the failure to the
      // handler below, which is where a population-level finding belongs and
      // where the population is recorded failed rather than healthy and empty.
      if current == from {
        return walkErr
      }
      problem, relevant := unreadableEntryProblem(
        base,
        from,
        "Markdown",
        current,
        walkErr,
        func(relative string) bool {
          return globs.matches(relative) || globs.couldMatchDescendant(relative)
        },
      )
      if relevant {
        recordPopulationFailure(inventories, artifactMarkdown, base)
        relative, _ := relativeProjectPath(from, current)
        problems = problems.add(populationSeverity(config, artifactMarkdown, base, relative, "*", true), problem)
      }
      // `WalkDir` passes a nil entry only for its root, which the guard above
      // answers, so this error belongs to a directory whose listing failed and
      // the walk continues with its siblings.
      return filepath.SkipDir
    }
    if entry.IsDir() {
      if current != from {
        relative, ok := relativeProjectPath(from, current)
        if !ok || !globs.couldMatchDescendant(relative) {
          return filepath.SkipDir
        }
      }
      return nil
    }
    relative, ok := relativeProjectPath(from, current)
    if !ok || !globs.matches(relative) {
      return nil
    }
    address := base.addressOf(relative)
    inventory, readErr := capture.read(address, current)
    project(relative, inventory, readErr)
    return nil
  })
  // An expanded reference selection may need fresh discovery. Files already
  // consumed remain part of this Check's snapshot even if that later walk no
  // longer sees them. Reproject their original inventory and failures only
  // where this phase selects the same address.
  capturedRelatives := make([]string, 0, len(capture.inventories[base.Absolute]))
  for relative := range capture.inventories[base.Absolute] {
    capturedRelatives = append(capturedRelatives, relative)
  }
  sort.Strings(capturedRelatives)
  for _, relative := range capturedRelatives {
    captured := capture.inventories[base.Absolute][relative]
    if _, seen := inventories[base.address(relative)]; !seen && globs.matches(relative) {
      project(relative, captured.inventory, captured.err)
    }
  }
  if err != nil {
    recordPopulationFailure(inventories, artifactMarkdown, base)
    problems = problems.add(severity, unlistableBaseProblem(base, "Markdown", err))
  }
  return problems
}

func scanMarkdownInventory(
  address artifactAddress,
  content string,
) (*artifactInventory, []string) {
  // The target is the path inside the population's base, while the location is
  // the path a reader opens. They are the same string for a project-rooted
  // population and deliberately differ for a rooted one: a citation that keeps
  // working when the document set is adopted by a sibling package cannot carry
  // that package's distance from the documents.
  path := address.Relative
  inventory := &artifactInventory{
    Path: address.Display,
    Type: artifactMarkdown,
  }
  problems := []string{}
  targetablePath := !containsWhitespace(path)
  fileUnitID := ""
  if targetablePath {
    fileUnitID = "markdown:" + address.Key + ":file"
    inventory.Units = append(inventory.Units, &evidenceUnit{
      ID:       fileUnitID,
      Target:   path,
      Type:     artifactMarkdown,
      Symbol:   "file",
      Path:     address.Display,
      Line:     1,
      Readable: "Markdown file",
    })
  } else {
    problem := "Markdown file '" + address.Display + "' cannot form an evidence target because its path contains whitespace. Rename the file so '@evidence <target> <reason>' can represent its path as one target token."
    problems = append(problems, problem)
    inventory.Problems = append(inventory.Problems, inventoryProblem{
      Symbol:  "*",
      Message: problem,
    })
  }

  // A byte order mark is encoding, not content. A document that opens with one
  // renders its first heading, but the mark would sit in front of the `#` and
  // hide that heading from the scan, so its unit and every obligation it owes
  // would vanish without a word.
  content = strings.TrimPrefix(content, "\xef\xbb\xbf")
  lines := strings.Split(content, "\n")
  hostAtLine := make([]string, len(lines))
  hostIDAtLine := make([]string, len(lines))
  // The nearest heading *unit* enclosing each line, which is not the same as its
  // host: a heading may open a region without materializing a unit. Kept apart
  // from hostIDAtLine because that value decides where a declaration sits, and
  // widening it would move citations rather than only digests.
  digestHostIDAtLine := make([]string, len(lines))
  currentDigestHostID := fileUnitID
  currentHost := "file"
  currentHostID := fileUnitID
  lexical, commentSpans := scanMarkdownRegions(content, lines)
  sections := markdownAnnotationSections(lexical)
  sectionAt := make([]int, len(lines))
  for index := range sectionAt {
    sectionAt[index] = -1
  }
  for position, section := range sections {
    for index := section.start; index < section.end; index++ {
      sectionAt[index] = position
    }
  }
  // The latest outline heading at each depth, so an annotation section can
  // name the heading it is nested in. Annotation headings never enter it: they
  // are metadata about a section, not sections of their own.
  outlineHosts := [7]markdownHost{}
  sectionOwners := make([]markdownHost, len(sections))
  headingUnitIDs := [5]string{}
  for index := range lines {
    if position := sectionAt[index]; position >= 0 {
      section := sections[position]
      if index == section.start {
        // An annotation answers for the section it is nested in: the nearest
        // heading shallower than its own, or the file. A heading of its own
        // depth is a sibling it does not belong to.
        sectionOwners[position] = markdownHost{symbol: "file", id: fileUnitID}
        for depth := section.level - 1; depth >= 1; depth-- {
          if outlineHosts[depth].symbol != "" {
            sectionOwners[position] = outlineHosts[depth]
            break
          }
        }
      }
      // Every line of the section, including a comment written in it, belongs
      // to that owner, and none of them is any unit's content: an annotation is
      // metadata exactly as an HTML comment is, so writing or editing one
      // expires no review.
      hostAtLine[index] = sectionOwners[position].symbol
      hostIDAtLine[index] = sectionOwners[position].id
      digestHostIDAtLine[index] = ""
      continue
    }
    visible := lexical[index].Heading
    level, title, ok := markdownHeading(visible)
    if ok {
      currentHost = "h" + decimal(level)
      currentHostID = "markdown:" + address.Key + ":" + currentHost + ":" + decimal(index+1)
      outlineHosts[level] = markdownHost{symbol: currentHost, id: currentHostID}
      for deeper := level + 1; deeper < len(outlineHosts); deeper++ {
        outlineHosts[deeper] = markdownHost{}
      }
      if level <= 4 {
        for descendantLevel := level; descendantLevel <= 4; descendantLevel++ {
          headingUnitIDs[descendantLevel] = ""
        }
      }
      // A heading that materializes no unit still opens a region, and that
      // region's content belongs to the nearest heading unit enclosing it. An
      // H5 or deeper, and an H2 whose title yields no anchor, are both such
      // headings.
      // Carrying the previous unit forward instead would attribute the region to
      // whatever unit the walk happened to see last, which is a sibling rather
      // than an ancestor when the skipped heading is shallower: editing text
      // under an anchorless H2 would then expire a review of the H3 above it,
      // which does not contain that text.
      currentDigestHostID = fileUnitID
      // Start at the deepest level the array holds rather than at this
      // heading's own. Only H1 through H4 ever write a slot, so a deeper
      // heading's first candidate ancestor is H4, and reading from its own
      // level indexed past the end: an H6 walked from 5 into a five-slot array
      // and took the whole rule down before it materialized anything. An H5
      // survived that only because it starts at the last valid slot.
      //
      // Clamp rather than widen the array. Widening would also seal it, since
      // `markdownHeading` refuses a level past 6, so this is a choice about
      // what the type says rather than about safety: the array is indexed by
      // heading level and sized to hold every materializable one, so its length
      // is the model. A wider array would carry slots nothing writes and stop
      // saying so. It is not indexed by ordinal, so slot zero is unused.
      for ancestorLevel := min(level-1, len(headingUnitIDs)-1); ancestorLevel >= 1; ancestorLevel-- {
        if headingUnitIDs[ancestorLevel] != "" {
          currentDigestHostID = headingUnitIDs[ancestorLevel]
          break
        }
      }
      if level <= 4 && targetablePath {
        title, anchor := markdownHeadingIdentity(title)
        if anchor == "" {
          problems = append(
            problems,
            "Markdown evidence unit at "+address.Display+":"+decimal(index+1)+" has no resolvable anchor. Add a non-empty heading title or an explicit '{#anchor}' suffix.",
          )
          inventory.Problems = append(inventory.Problems, inventoryProblem{
            Symbol:  currentHost,
            Message: problems[len(problems)-1],
          })
        } else {
          // Clamped like the digest walk above, though the `level <= 4` around
          // this block already bounds it. Both walks read the same array, so
          // both state the same bound rather than one of them depending on a
          // condition someone could move.
          parentID := fileUnitID
          for ancestorLevel := min(level-1, len(headingUnitIDs)-1); ancestorLevel >= 1; ancestorLevel-- {
            if headingUnitIDs[ancestorLevel] != "" {
              parentID = headingUnitIDs[ancestorLevel]
              break
            }
          }
          unit := &evidenceUnit{
            ID:       "markdown:" + address.Key + ":" + currentHost + ":" + decimal(index+1),
            ParentID: parentID,
            Target:   path + "#" + anchor,
            Type:     artifactMarkdown,
            Symbol:   currentHost,
            Path:     address.Display,
            Line:     index + 1,
            Readable: "Markdown " + strings.ToUpper(currentHost) + " '" + title + "'",
          }
          inventory.Units = append(inventory.Units, unit)
          headingUnitIDs[level] = unit.ID
          currentDigestHostID = unit.ID
        }
      }
    }
    hostAtLine[index] = currentHost
    hostIDAtLine[index] = currentHostID
    digestHostIDAtLine[index] = currentDigestHostID
  }

  reportUnreadableMarkdownTags(inventory, address.Display, lexical, sections)

  sequence := 0
  var commentLines lineIndex
  if len(commentSpans) != 0 {
    commentLines = newLineIndex(content)
  }
  for _, match := range commentSpans {
    commentStart := match[0]
    line := commentLines.lineAt(commentStart)
    // `<!-->` and `<!--->` are complete comments with no body, so their closing
    // marker overlaps their opening one and there is nothing to parse.
    bodyStart, bodyEnd := match[0]+4, match[1]-3
    if bodyEnd < bodyStart {
      continue
    }
    comment := content[bodyStart:bodyEnd]
    if !mayContainEvidenceTag(comment) {
      continue
    }
    carrier := address.tagCarrier(line, markdownHost{symbol: hostAtLine[line-1], id: hostIDAtLine[line-1]})
    for _, parsed := range parseDeclarations(comment) {
      sequence++
      inventory.Declarations = append(inventory.Declarations, carrier.declaration(parsed, sequence))
    }
    for _, parsed := range parseReviews(comment) {
      inventory.Reviews = append(inventory.Reviews, carrier.review(parsed))
    }
  }
  for position, section := range sections {
    carrier := address.tagCarrier(section.start+1, sectionOwners[position])
    regions := markdownSectionRegions(lines, lexical, section)
    for _, parsed := range parseRegionDeclarations(regions, false, 0) {
      sequence++
      inventory.Declarations = append(inventory.Declarations, carrier.declaration(parsed, sequence))
    }
    for _, parsed := range parseRegionReviews(regions, 0) {
      inventory.Reviews = append(inventory.Reviews, carrier.review(parsed))
    }
  }
  assignMarkdownDigests(inventory, content, lines, digestHostIDAtLine, commentSpans)
  inventory.SemanticHash = computeInventorySemanticHash(inventory)
  inventory.HasSemanticHash = true
  return inventory, problems
}

// markdownHost names the host a Markdown line belongs to: the symbol a claim
// selects it by and the identity its declarations record.
type markdownHost struct {
  symbol string
  id     string
}

// tagCarrier describes the documentation that opens at a line of a document and
// belongs to a host.
func (address artifactAddress) tagCarrier(line int, host markdownHost) tagCarrier {
  return tagCarrier{
    Type:            artifactMarkdown,
    Address:         address.Key,
    Path:            address.Display,
    Line:            line,
    HostID:          host.id,
    SemanticHostIDs: []string{host.id},
    Hosts:           symbolSet{host.symbol: true},
  }
}

// assignMarkdownDigests gives every unit the text it alone owns.
//
// A heading owns its own line and the body under it up to the next heading, and a
// deeper heading starts a unit of its own, so the partition is exactly what
// `digestHostIDAtLine` records while walking. Composing a subtree belongs to
// `scopeIndex`, which is why nothing is folded in here: an H2 whose own body never
// changed keeps its own digest even when an H3 beneath it did.
//
// This is where Markdown and TypeScript genuinely differ. A document can be
// partitioned into disjoint regions, so a Markdown unit's digest really is
// independent of its subtree. A declaration cannot: `interface ISale`
// textually contains the members it declares, so a TypeScript unit's digest
// covers its descendants whether anything wants it to or not.
// `evidenceUnit.Digest` records the consequence; do not carry the Markdown
// intuition across.
//
// The text cut out of every digest is exactly what the declaration scan reads
// as a tag position: each closed HTML comment outside code and rendered
// examples. The shared lexical scan records exact original-byte spans, so a
// span may open after prose, close before prose, or run
// across lines, and it may not be a whole line. Cutting spans rather than lines
// keeps the prose beside a comment in the digest, so a content change there
// still expires a review, while writing the review changes nothing it is
// checked against. A `<!--` that never closes matches no span, is read as no
// tag, and so stays content.
//
// A line left holding nothing but comment spans is dropped, and so is the one
// blank line after it when a blank line stood before it. A comment written as a
// paragraph of its own is set off by blank lines on both sides, and keeping
// both would let adding or removing the comment add or remove a blank line of
// the unit it sits in, which is the tag position changing the digest after all.
func assignMarkdownDigests(
  inventory *artifactInventory,
  content string,
  lines []string,
  digestHostIDAtLine []string,
  spans [][2]int,
) {
  owned := map[string][]string{}
  next := 0
  lineStart := 0
  // Whether the last line kept was blank, and whether the blank line that
  // follows a dropped comment paragraph is the second of its pair.
  keptBlank := false
  dropBlank := false
  for index, rawLine := range lines {
    lineEnd := lineStart + len(rawLine)
    id := digestHostIDAtLine[index]
    for next < len(spans) && spans[next][1] <= lineStart {
      next++
    }
    remainder := strings.Builder{}
    cursor := lineStart
    cut := false
    for k := next; k < len(spans) && spans[k][0] < lineEnd; k++ {
      cut = true
      if spans[k][0] > cursor {
        remainder.WriteString(content[cursor:spans[k][0]])
      }
      cursor = max(cursor, min(spans[k][1], lineEnd))
    }
    if cursor < lineEnd {
      remainder.WriteString(content[cursor:lineEnd])
    }
    lineStart = lineEnd + 1
    text := strings.TrimSuffix(remainder.String(), "\r")
    if id == "" {
      continue
    }
    blank := strings.TrimSpace(text) == ""
    // A line holding nothing but comment spans is a tag position, not content.
    if cut && blank {
      dropBlank = keptBlank
      continue
    }
    if blank && dropBlank {
      dropBlank = false
      continue
    }
    dropBlank = false
    keptBlank = blank
    owned[id] = append(owned[id], text)
  }
  for _, unit := range inventory.Units {
    unit.Digest = contentDigest(strings.Join(owned[unit.ID], "\n"))
  }
}

// selectedByMarkdownPopulation reports whether any configured population reads
// this file for the symbol a scan problem was filed under.
//
// Claims are asked as well as references. A scan problem says the file
// materialized less than it looks like it should, and that is a hole on either
// side: a reference loses evidence units, while a claim loses the hosts that owe
// acknowledgements. The claim side was the silent one. A whitespace-named claim
// file forms no target, so it contributes no host, drops out of the obligation,
// and said nothing at all; the same file pointed at by a reference reported the
// path immediately.
//
// The claim is matched on its own symbol set for the reason a reference is: a
// problem about a kind this population does not read is not its problem. The
// wildcard symbol still reaches both, which is what carries the unaddressable
// path, since that one is about the file rather than about any heading kind.
func selectedByMarkdownPopulation(
  config graphConfig,
  base populationBase,
  path string,
  symbol string,
) bool {
  for _, claim := range config.Claims {
    if claim.Type == artifactMarkdown &&
      claim.Base.Absolute == base.Absolute &&
      claim.Files.matches(path) &&
      (symbol == "*" || claim.Symbols.contains(symbol)) {
      return true
    }
    for _, reference := range claim.References {
      if reference.Type == artifactMarkdown &&
        reference.Base.Absolute == base.Absolute &&
        reference.Files.matches(path) &&
        (symbol == "*" || reference.Symbols.contains(symbol)) {
        return true
      }
    }
  }
  return false
}

// markdownAnnotationSection is one visible heading annotation: the zero-based
// line of its opening heading, the line after its explanation, and the
// opening heading's depth.
type markdownAnnotationSection struct {
  start int
  end   int
  level int
}

// markdownAnnotationSections finds every visible H2-H4 annotation heading and
// the explanation under it.
//
// The headings are the outline's own: the lexical heading view decides them,
// so a heading inside code, a rendered example or a comment opens nothing, and
// one inside a blockquote or a list is not a heading of the document at all. A
// section ends at the next heading of its depth or shallower, which is the next
// part of the document, or at the next annotation heading, which starts its
// own. A deeper ordinary heading divides the explanation and stays inside it.
func markdownAnnotationSections(lexical []markdownLexicalLine) []markdownAnnotationSection {
  sections := []markdownAnnotationSection{}
  for index := 0; index < len(lexical); {
    level, title := documentationHeading(lexical[index].Heading)
    if _, opened := openAnnotation(lexical[index].Heading, level, title); level == 0 || !opened {
      index++
      continue
    }
    end := index + 1
    for ; end < len(lexical); end++ {
      next, nextTitle := documentationHeading(lexical[end].Heading)
      if next == 0 {
        continue
      }
      if _, opened := openAnnotation(lexical[end].Heading, next, nextTitle); opened || next <= level {
        break
      }
    }
    sections = append(sections, markdownAnnotationSection{start: index, end: end, level: level})
    index = end
  }
  return sections
}

// markdownSectionRegions presents one visible annotation section to the shared
// annotation grammar.
//
// Headings keep their outline reading, so the grammar sees the same depths the
// outline does. Every other line is explanatory prose: it can explain, but in
// rendered Markdown only a heading carries an annotation, so it opens and ends
// none.
func markdownSectionRegions(
  lines []string,
  lexical []markdownLexicalLine,
  section markdownAnnotationSection,
) []documentationRegionLine {
  regions := make([]documentationRegionLine, 0, section.end-section.start)
  for index := section.start; index < section.end; index++ {
    if level, title := documentationHeading(lexical[index].Heading); level != 0 {
      regions = append(regions, documentationRegionLine{
        text:        strings.TrimSpace(lexical[index].Heading),
        heading:     level,
        title:       title,
        explanatory: true,
      })
      continue
    }
    regions = append(regions, documentationRegionLine{
      text:        markdownReadableProse(strings.TrimSuffix(lines[index], "\r"), lexical[index]),
      explanatory: true,
    })
  }
  return regions
}

// markdownReadableProse returns what a reader of the rendered document reads
// as prose on one line, or nothing when the line is no prose.
//
// Whether a line explains is decided by the prose view: a line left empty once
// code, rendered examples, comments and escapes are removed is an example or
// metadata, so an example cannot supply a missing reason. Two visible lines are
// no prose either. A closing fence is the code block's syntax although the
// parser leaves it outside the block, and a line opening a tag is an
// annotation nothing reads, which is reported on its own rather than becoming
// the explanation of another.
//
// What an explaining line says is read from the heading view instead, which
// removes comments but keeps inline code and the other inline text a reader
// reads, so a review description shown in a diagnostic keeps its words.
func markdownReadableProse(line string, lexical markdownLexicalLine) string {
  if _, opened := markdownProseTag(markdownLineContent(lexical.Prose)); opened {
    return ""
  }
  prose := markdownKeptText(line, lexical.Prose)
  if prose == "" {
    return ""
  }
  if _, _, _, fence := markdownFence(markdownLineContent(prose)); fence {
    return ""
  }
  return markdownKeptText(line, lexical.Heading)
}

// markdownKeptText keeps the bytes of a line that a lexical view left
// unmasked. A view never moves a byte, so comparing positions is exact, and a
// sentinel a view writes over masked bytes differs from the source it hides.
func markdownKeptText(line string, view string) string {
  kept := []byte(line)
  for index := range kept {
    if index >= len(view) || view[index] != line[index] {
      kept[index] = ' '
    }
  }
  return strings.TrimSpace(string(kept))
}

// markdownProseTag returns the tag a line of visible prose opens, spelled the
// way an unreadable-tag diagnostic names it.
func markdownProseTag(content string) (string, bool) {
  if tag, _, found := declarationLine(content); found {
    return "@" + string(tag), true
  }
  if reviews, _, opened := reviewLine(content); opened {
    return reviewMarkerFor(reviews), true
  }
  return "", false
}

func markdownFence(line string) (rune, int, string, bool) {
  indent := 0
  for indent < len(line) && line[indent] == ' ' {
    indent++
  }
  if indent > 3 {
    return 0, 0, "", false
  }
  runes := []rune(line[indent:])
  if len(runes) < 3 || (runes[0] != '`' && runes[0] != '~') {
    return 0, 0, "", false
  }
  count := 1
  for count < len(runes) && runes[count] == runes[0] {
    count++
  }
  if count < 3 {
    return 0, 0, "", false
  }
  remainder := string(runes[count:])
  if runes[0] == '`' && strings.Contains(remainder, "`") {
    return 0, 0, "", false
  }
  return runes[0], count, remainder, true
}

func markdownHeading(line string) (int, string, bool) {
  space := 0
  for space < len(line) && line[space] == ' ' && space < 4 {
    space++
  }
  if space > 3 || space >= len(line) || line[space] != '#' {
    return 0, "", false
  }
  level := 0
  for space+level < len(line) && line[space+level] == '#' {
    level++
  }
  if level == 0 || level > 6 {
    return 0, "", false
  }
  next := space + level
  if next < len(line) && line[next] != ' ' && line[next] != '\t' {
    return 0, "", false
  }
  title := strings.TrimSpace(line[next:])
  trimmedHashes := strings.TrimRight(title, "#")
  if trimmedHashes != title && (trimmedHashes == "" || strings.HasSuffix(trimmedHashes, " ") || strings.HasSuffix(trimmedHashes, "\t")) {
    title = strings.TrimSpace(trimmedHashes)
  }
  return level, title, true
}

func markdownHeadingIdentity(title string) (string, string) {
  if match := explicitAnchorPattern.FindStringSubmatch(title); len(match) == 2 {
    cleanTitle := strings.TrimSpace(explicitAnchorPattern.ReplaceAllString(title, ""))
    return cleanTitle, match[1]
  }
  return title, markdownSlug(title)
}

// markdownSlug derives the anchor of a heading that declares none. A mark
// belongs to the letter before it: a vowel sign, or a decomposed accent.
func markdownSlug(title string) string {
  var builder strings.Builder
  lastHyphen := false
  for _, char := range strings.ToLower(title) {
    switch {
    case unicode.IsLetter(char), unicode.IsMark(char), unicode.IsNumber(char), char == '_':
      builder.WriteRune(char)
      lastHyphen = false
    case char == '-' || unicode.IsSpace(char):
      if builder.Len() > 0 && !lastHyphen {
        builder.WriteRune('-')
        lastHyphen = true
      }
    }
  }
  return strings.Trim(builder.String(), "-")
}

// reportUnreadableMarkdownTags records every tag written where this artifact
// kind cannot read one.
//
// A Markdown declaration is read from an HTML comment or from an H2, H3 or H4
// annotation heading of the document. Written as prose it reaches no host and
// used to be discarded without a word, leaving the coverage diagnostic that
// follows to name the reference and suggest writing the citation the author
// had already written. TypeScript answers this shape and the Prisma bridge
// answers its own; this is the kind that was left silent.
//
// A heading whose title opens a tag is the same mistake when it carries
// nothing: an H1, H5 or H6, or a heading inside a blockquote or a list, which
// is no heading of the document's outline. Every heading that does open an
// annotation section is skipped, since the section reads it.
//
// A fenced block is an example rather than a citation and stays silent, which
// is not a concession: this product's own documentation shows tags inside
// fences, and reporting them would fail its build. An indented code block is
// the same case in another spelling. The maintained CommonMark parser decides
// indentation relative to the enclosing list and quote containers. Inline code,
// escaped delimiters and the supported HTML/MDX example carriers stay silent
// under the same lexical classification used by headings and metadata.
//
// The tag has to open its line, which is the discrimination every reader in
// this package performs, so a sentence mentioning one describes it rather than
// declaring it.
func reportUnreadableMarkdownTags(
  inventory *artifactInventory,
  location string,
  lexical []markdownLexicalLine,
  sections []markdownAnnotationSection,
) {
  openers := make(map[int]bool, len(sections))
  for _, section := range sections {
    openers[section.start] = true
  }
  for index, line := range lexical {
    trimmed := markdownLineContent(line.Prose)
    if tag, found := markdownProseTag(trimmed); found {
      inventory.Unreadable = append(inventory.Unreadable, unreadableMarkdownProblem(tag, location, index+1, false))
      continue
    }
    if openers[index] {
      continue
    }
    if level, title := documentationHeading(trimmed); level != 0 {
      if tag, found := markdownProseTag(title); found {
        inventory.Unreadable = append(inventory.Unreadable, unreadableMarkdownProblem(tag, location, index+1, true))
      }
    }
  }
}

// markdownLineContent drops the markers that carry a line rather than say
// anything.
//
// A citation written as a bullet or inside a quote is the same mistake as one
// written bare, and an author reaching for a list is if anything more likely
// than one writing a lone paragraph. Reading the line without its marker is
// what lets the report name them, while the tag still has to be the first
// content on the line, so a sentence mentioning one goes on describing it.
func markdownLineContent(line string) string {
  content := strings.TrimSpace(line)
  for {
    stripped := strings.TrimSpace(strings.TrimPrefix(content, ">"))
    if stripped != content {
      content = stripped
      continue
    }
    if marker := markdownListMarker(content); marker != 0 {
      content = strings.TrimSpace(content[marker:])
      continue
    }
    return content
  }
}

// markdownListMarker reports the length of a leading list marker, or zero.
func markdownListMarker(content string) int {
  for _, bullet := range []string{"- ", "* ", "+ "} {
    if strings.HasPrefix(content, bullet) {
      return len(bullet)
    }
  }
  digits := 0
  for digits < len(content) && content[digits] >= '0' && content[digits] <= '9' {
    digits++
  }
  if digits == 0 || digits+1 >= len(content) {
    return 0
  }
  if punctuation := content[digits]; punctuation != '.' && punctuation != ')' {
    return 0
  }
  if content[digits+1] != ' ' {
    return 0
  }
  return digits + 2
}

// unreadableMarkdownProblem names the position and the moves that fix it.
//
// Both carriers are named because either repairs the line: a visible heading
// keeps a long explanation readable, and a comment keeps a short one out of the
// rendered page.
func unreadableMarkdownProblem(tag string, location string, line int, heading bool) string {
  cause := "a Markdown declaration is read from an HTML comment or from an H2, H3 or H4 annotation heading, and this line is prose"
  if heading {
    cause = "a Markdown declaration is read from an HTML comment or from an H2, H3 or H4 heading of the document itself, and this heading is neither"
  }
  return "Unreadable " + tag + " at " + location + ":" + decimal(line) + ": " + cause + ", so nothing reads the tag." +
    " Write it as a '## " + tag + " <target>' heading with " + unreadableMarkdownField(tag) + " below it," +
    " or wrap it as '<!-- " + tag + " <target> " + unreadableMarkdownField(tag) + " -->'."
}

// unreadableMarkdownField names what follows a target for this tag.
//
// A review carries a description of what was checked rather than a reason, and
// every other review diagnostic in this package says so. One template for both
// families would tell an author to write the wrong field.
func unreadableMarkdownField(tag string) string {
  if strings.HasSuffix(tag, "Review") {
    return "<what you checked>"
  }
  return "<reason>"
}
