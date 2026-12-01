# Native Platform Boundaries

A declaration with no native filesystem, path identity or process boundary excludes this item.

## OS-neutral implementation

Does the declaration keep its contract on every supported OS?

Use abstractions that hold on every supported OS, and isolate native differences behind an explicit boundary. An OS name says nothing about case policy or capabilities.

State how the declaration learns actual platform capabilities and how a path separates filesystem identity from URL spelling. State how process arguments are represented and any remaining platform assumption.
