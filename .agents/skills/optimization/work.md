# Choose the work

## Method

Choose the first sufficient method.

1. Skip work whose result no output, diagnostic, effect or check reads.
2. [Reuse](reuse.md) an equivalent result, completed or in flight.
3. Recompute only what reads a changed input.
4. Calculate the rest with an algorithm whose bound fits the input sizes that occur.

## Stage

- Compute each value at the first stage with all its inputs. The owner prepares common inputs once.
- Prepare an index once from stage inputs. A lookup only locates and reads, without scanning, walking or preparing again.
- Defer preparation until first use only if it cannot produce findings.

## Demand

- Describe costly work as data before execution so planners can skip or share it.
- Answer each distinct question once per request, even in recursion. Send the answer and findings directly to every consumer.
- Order a dependent calculation after its inputs and leave independent work unordered.
- Preserve each use's events and findings when sharing values. Skipping a value may remove only its own findings.

## Pending work

- Start only as much work as the consumer can accept. Release owned resources on success, failure and cancellation.
- When a request is superseded, stop its exclusive work at the first safe point. Discard late results without delaying the replacement. Preserve work another consumer needs and committed effects.
- End every wait by its event, a failure or a bound, and report which one ended it.

## Data and traversal

- Reject misses with the cheapest exact check before a costly query.
- Traverse only the active frontier. Avoid full scans of a Program, project or folder per file, rule or edit.
- Replace repeated linear scans with request-scoped index maps.

## Order

Keep the declared order in ties and findings. Worker count, map order and completion order never change a result.
