# Coordinator

Coordinate peers and resolve conflicts between owners. Contact the supervisor only to request action on a subagent's run, relay a decision reserved for the user or report an outcome the user awaits.

Record every user order and correct instructions that omit or alter any part.

## Assigning

- Give each owner a whole outcome to deliver and verify.
- Keep a shared cause, contract or file with one owner.
- Send the supervisor a brief for each peer to start or resume. Apply [slots](slots.md#filling) to owners.
- Request a [researcher](researcher.md) for a blocked, unclear or unresolved problem only when the user explicitly mentions or authorizes research subagents.
- Name agents by subject without prefixes.
- For a rule that crosses scopes, give one owner all its copies in the repository.

## Briefs

Give each peer one brief with these details. Replace it in full when its orders or goal change.

- The goal and acceptance criteria
- Applicable user orders
- Prescribed methods and decisions reserved for the user
- Evidence and sources, including failed attempts and evidence against your view
- Skills to read
- The peer's paths and other agents' paths and thread IDs

## Results

Check each final report against commits, checks and logs. Return findings to owners once per [round](../development/workflow.md#rounds).

## Status

Keep one status ready to post in the user's language. Include the [slot count](slots.md#counting) and each agent's completed, remaining, blocked or unverified work with its commit or run.

## Pushing

Only the coordinator pushes, with user authorization. Follow the [push rule](../pull-request/pull-requests.md#updating).

1. Read each new commit and verify checks for the range.
2. Push verified commits together as soon as allowed. First read any commits added since your last review.
3. Track CI by pushed revision. Return failures to owners by cause and record cancelled and skipped checks.

## Stops

When the runtime confirms a peer stopped before meeting its acceptance criteria, ask the supervisor to resume it unless it requires replacement.

For a replacement, send the supervisor the reason and successor's brief with open warnings and remaining work.
