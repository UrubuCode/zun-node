// `lib/internal/event_target.js` — only `NodeEventTarget`, which the
// `test-timers-*-promisified.js` files build as a stand-in `AbortSignal` to
// check that a timer removes its `'abort'` listener again.
//
// It is the host `EventTarget` plus the listener bookkeeping that
// `events.getEventListeners` reads (see `__eventsTrackTargetListener` in
// src/events/events.ts): the host keeps its handler list internal.
class NodeEventTarget extends EventTarget {
  // Tests set `aborted` on one to pass it off as a signal; a typed instance
  // only takes a declared field.
  aborted: any = undefined;

  constructor() {
    super();
  }
}

const __node_internal_event_target: any = {
  NodeEventTarget: NodeEventTarget,
  EventTarget: EventTarget,
  Event: Event,
};
