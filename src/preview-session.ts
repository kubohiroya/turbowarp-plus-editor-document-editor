// SPDX-License-Identifier: MPL-2.0
import type {Disposable, DocumentAdapter, DocumentSnapshot, PreviewAttempt, PreviewReady} from './types.ts';

type Selection = {
  owner: DocumentAdapter | null;
  snapshot: DocumentSnapshot | null;
  kind: string | null;
};

/** A new attempt invalidates even an older attempt for the same document and tab. */
export function createPreviewSession(selection: () => Selection) {
  let active: {attempt: PreviewAttempt; controller: AbortController; handle?: Disposable | null} | null = null;
  let ready: PreviewReady | null = null;
  let pending = false;

  function matches(attempt: PreviewAttempt | null | undefined) {
    const {owner, snapshot, kind} = selection();
    return !!attempt && attempt.owner === owner && attempt.snapshot === snapshot && attempt.kind === kind;
  }
  function reset() {
    const previous = active;
    active = null;
    ready = null;
    pending = false;
    previous?.controller.abort();
    previous?.handle?.dispose();
  }
  function start(attempt: PreviewAttempt) {
    reset();
    const controller = new AbortController();
    active = {attempt, controller};
    pending = true;
    const current = () => active?.attempt === attempt && !controller.signal.aborted && matches(attempt);
    return {
      signal: controller.signal,
      current,
      publish(source: string, handle?: Disposable | null) {
        if (!current()) {
          handle?.dispose();
          return;
        }
        active!.handle = handle;
        ready = {...attempt, source};
      },
      finish() {
        if (!current()) return false;
        pending = false;
        return true;
      }
    };
  }
  return {
    reset, start,
    get ready() {return ready;},
    get pending() {return pending;},
    attempted: () => matches(active?.attempt),
    displayed: () => !pending && matches(ready),
    /** Playback can change the baseline without changing the displayed source. */
    renew(previous: DocumentSnapshot, next: DocumentSnapshot) {
      if (active?.attempt.snapshot === previous) active.attempt.snapshot = next;
      if (ready?.snapshot === previous) ready.snapshot = next;
    }
  };
}
