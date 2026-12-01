# Performance

Answer from the operation and its helpers; moving work to another layer does not remove its cost.

## Efficient algorithms

Does the operation do only the work its result needs, with clear ownership and bounds?

Explain the division of work, the input sizes that drive its cost and the dominant cost across calls. Justify full traversals and rebuilding. Base speed claims on comparable measurements.

The owner prepares common inputs once.

## Reuse equivalent work

Does the operation reuse completed or in-flight results whenever the contract permits?

State what is shared, which inputs, dependencies and effects decide equivalence, and how identity and invalidation keep it valid. A matching key or a quiet watcher alone does not prove equivalence, and effectful work is not shared because its results match.

## Bound retention and release resources

Does the operation hold its data, handles and tasks only as long as its owner needs them?

Give the bound and identify what acquires and releases them through completion, failure, cancellation or transfer. Keep handles, bytes and tasks distinct. If no bound exists, say so.
