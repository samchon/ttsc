# Store a result

## Decide

- Lend immutable data while valid. Give writers separate copies.
- Store a result only if equal inputs recur and the calculation costs more than the key, comparison and copy.
- Move repeated preparation and misplaced work to the proper earlier stage. Never hide either with a cache.
- Only a resident host, an adapter session or a store on disk may keep results across requests. Give each store one owner, a bound and a release. Size it for at least the number of alternating inputs.
- Never keep a result in a module-level variable that no owner releases, a property of an input or a cache passed as a parameter.
- Keep a scratch buffer across calls only if no call reads what another left, no reference escapes and a nested call gets its own.

## Key

- Include the tool version, lookups that find nothing and every input affecting the result or findings. Exclude unread inputs.
- Compare inputs exactly. A matching timestamp or a quiet watcher alone proves nothing.
- State the rule of one key or stamp at one owner, however many stores use it.

## Change an input

- Recompute dependent results only on request. If a result and its findings match the previous ones, keep what depends on it.
- Replace stored results only with complete results for current inputs. Publish a stored entry in one step, so that no reader sees a part.
- Refuse a damaged or unreadable entry and calculate from the inputs. Never serve it and never take it for an absent one.

## Test

- Repeat a request and change an unread input. Require the stored result.
- Vary each read input and the tool version separately. Require recomputation. Restore the input and require the original result.
- Change a finding alone and require each consumer that reads it to see the change.
- After an edit yielding no result, require no stale answer.
