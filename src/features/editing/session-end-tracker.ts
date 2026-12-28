/**
 * Remembers which editor session the last end listener call ended, but only for the synchronous continuation that
 * follows that end (D-137 R2 review 1; R3 follow-up d). A guarded pane close continues after the guard ended its
 * session: the continuation's `endEditing` call recognises "its" just-ended session once. Every end path records here,
 * including paths that never call `endEditing` (a mode or project switch, a profile change, a continued guard into
 * another view); the record expires after the current task, so a later, unrelated call for that old session can
 * never be mistaken for a continuation.
 */
export interface EndedSessionTracker {
  /** Called by the end listener for every ended session. */
  record: (sessionId: string) => void;
  /** True when `sessionId` is the session that just ended; always clears the record. */
  consume: (sessionId: string) => boolean;
}

export function createEndedSessionTracker(schedule: (task: () => void) => void = queueMicrotask): EndedSessionTracker {
  let ended: string | null = null;
  return {
    record: sessionId => {
      ended = sessionId;
      schedule(() => { if (ended === sessionId) ended = null; });
    },
    consume: sessionId => {
      const match = ended === sessionId;
      ended = null;
      return match;
    },
  };
}
