// `test/common/tick.js` — call `cb` after `x` turns of the event loop, each
// turn being one `setImmediate`.
function __node_harness_tick_fn(x: any, cb: any): void {
  let left: number = Number(x);
  const ontick: any = (): void => {
    left = left - 1;
    if (left === 0) {
      if (typeof cb === "function") cb();
    } else {
      setImmediate(ontick);
    }
  };
  setImmediate(ontick);
}

const __node_harness_tick: any = __node_harness_tick_fn;
