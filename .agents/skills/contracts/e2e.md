# E2E Contracts

These items add to the [test contracts](testing.md) for real-boundary tests.

## Necessary boundary

Does the test need a real connection that unit calls cannot verify?

Keep parsing, rules, options and state logic in units. Check here only assembly, transport, installation or host behavior. Invoking a CLI or building Go is no reason by itself.

State the components and connection exercised and the failure a unit call cannot detect.

## Shared execution

Does the test reuse installations, builds, project loads and host sessions?

Batch cases around the fewest preparations, keeping each case's failure observable. Go contributor semantics never rebuild or relaunch a host per rule or input. Separate jobs or workers do not remove repeated work.

State which preparation the case reuses and what changed input justifies an extra one.

## State isolation and reuse validity

Does a shared preparation leave each case independent of earlier ones?

Share a preparation only among consumers with equivalent inputs and effects. Keep a real cold or invalidated state when that transition is under test. Prefer a bounded reset to wholesale cache deletion or per-case rebuilds.

State the artifact identity, cache inputs and invalidation, mutable state and reset. Name who ends each shared process, handle and directory on success, failure and cancellation.

## Preserved coverage

Does moving or merging scenarios keep every valid distinction, failure path and boundary?

Fewer cases, a green run or a shorter time is no evidence of equal coverage. State where each surviving assertion lives.
