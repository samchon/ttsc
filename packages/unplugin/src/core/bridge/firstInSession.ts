/**
 * Whether a session of a host raises a topic for the first time, which decides
 * whether its user is warned. The question itself marks the topic.
 *
 * A module variable would answer for the whole process. A later build or dev
 * server would then never be told, and the topics of ended ones would stay
 * (samchon/ttsc#3956).
 *
 * @param session An object that lives as long as the session, such as its
 *   bridge.
 * @param topic What the warning is about, compared as text.
 * @evidence contracts/common.md#principled-implementation The session is an object of its own, so two sessions of one project each raise the topic once.
 * @evidence contracts/common.md#clear-and-simple-design One question owns the memory of all warnings that a session gives once; each warning keeps its own text.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is suppressed by time or by a count of warnings.
 * @evidence contracts/common.md#meaningful-documentation The prose states that asking marks the topic, and why the process is no owner.
 * @evidence contracts/portability.md#os-neutral-implementation Topics are compared as text; no path is interpreted.
 * @evidence contracts/performance.md#efficient-algorithms One weak lookup and one set lookup.
 * @evidence contracts/performance.md#reuse-equivalent-work The mark suppresses a repeated report and says nothing about the state it reports.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A session keeps one text per topic, and the weak key releases them with the session.
 */
export function firstInSession(session: object, topic: string): boolean {
  let topics = RAISED.get(session);
  if (topics === undefined) {
    topics = new Set();
    RAISED.set(session, topics);
  }
  if (topics.has(topic)) return false;
  topics.add(topic);
  return true;
}

/** The topics each live session has raised. */
const RAISED = new WeakMap<object, Set<string>>();
