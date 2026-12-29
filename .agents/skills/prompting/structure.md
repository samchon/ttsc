# Skill structure

## Rule ownership

- Give each rule one owner, the page governing that work. Resolve overlaps and conflicts there.
- Repeat a rule outside its owner only in an [entry file](#entry-files) or on a page whose readers or checks cannot open the owner.
- If a rule already covers a failure, fix the work that violated it.
- Correct missing or conflicting rules at their owner and in inbound links.
- Incorporate lessons at the owner of the affected rule, never in a separate list.

## Sections

Give each section one purpose and a short, distinct sentence-case heading. Group related topics under H2s and subsections under H3s.

## Entry files

<!-- @reference [Claude Code memory](https://code.claude.com/docs/en/memory) advises a target under 200 lines for an instruction file, because longer files consume more context and reduce adherence. -->

- Use only `AGENTS.md` as the entry to agent instructions; `CLAUDE.md` only imports it. Keep agent rules out of READMEs, which introduce projects to people.
- Put the most consequential points first, one per line, and open each group with a lead sentence.
- Repeat only rules consequential in that folder, one line each with a link to the owner and no change in scope.

### Root file

Keep the root `AGENTS.md` under 200 lines. Include rules needed across sessions or at startup and a verb-led trigger for each top-level skill.

### Folder files

- Open each folder's `AGENTS.md` by defining its module, responsibilities and exclusions.
- Follow with rules and pitfalls the code cannot show. Move longer guidance into the folder's `.agents/skills/` and link it here.

## Skill files

### Root and folder skills

Root `.agents/skills/` pages state cross-workspace principles of architecture, boundaries, optimization and verification.

Write each folder's `AGENTS.md` and `.agents/skills/` from the module's enduring purpose, boundaries, rules and contracts. Even on shared topics, never copy root rules, list temporary tasks or describe one-off fixtures.

### Files and portals

- Give each distinct skill a top-level `.agents/skills/<name>/SKILL.md`, with the directory's name as `name` and a short, specific third-person description.
- Use `SKILL.md` as a portal for multiple substantial, independently readable topics. Include only scope and links by task.
- Name a nested portal's skill `<parent>-<folder>`.
- Give each file in a skill one task and a name that describes it.

## Links

- Link from a portal to its children, from a consumer to the rule it uses and from a folder's `AGENTS.md` to the skills it applies.
- Never link from a child to an ancestor, from a rule to its consumers or from a skill to a folder's `AGENTS.md`.
- Keep links between pages acyclic.
- Keep every skill page reachable from its entry `AGENTS.md`.

## Reading skills

Start at the root `AGENTS.md` and follow only the links that match the task.
