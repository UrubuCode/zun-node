// `test/common/gc.js` of Node v25.0.0, over `globalThis.gc`.

const __harnessGcRegistry: any = new FinalizationRegistry((listener: any): void => listener.ongc());

const __harnessGcTurn = (): any => new Promise((resolve: any): any => setImmediate(resolve));
const __harnessGcWait = (ms: number): any => new Promise((resolve: any): any => setTimeout(resolve, ms));

const __node_harness_gc: any = {
  // Node learns of it through the destroy hook of an `AsyncResource` that only
  // the object holds; a registry says the same thing.
  onGC(target: any, listener: any): void {
    __harnessGcRegistry.register(target, listener);
  },

  async gcUntil(name: any, condition: any, maxCount?: any, options?: any): Promise<void> {
    let what: any = name;
    let done: any = condition;
    if (typeof what === "function") {
      done = what;
      what = undefined;
    }
    const limit: number = maxCount === undefined ? 10 : maxCount;
    for (let count = 0; count < limit; count++) {
      await __harnessGcTurn();
      await (options === undefined ? (globalThis as any).gc() : (globalThis as any).gc(options));
      await __harnessGcTurn();
      if (done()) return;
    }
    throw new Error("Test " + what + " failed");
  },

  async runAndBreathe(fn: any, repeat: number, waitTime?: any): Promise<void> {
    for (let i = 0; i < repeat; i++) {
      await fn();
      await __harnessGcWait(waitTime === undefined ? 20 : waitTime);
    }
  },

  async checkIfCollectable(fn: any, maxCount?: any): Promise<void> {
    const limit: number = maxCount === undefined ? 4096 : maxCount;
    let finalized: boolean = false;
    let count: number = 0;
    const registry: any = new FinalizationRegistry((): void => {
      finalized = true;
    });
    const create = async (): Promise<void> => {
      const made: any = await fn();
      registry.register(made, undefined);
      if (count++ < limit && !finalized) setImmediate(create);
    };
    create();
  },
};
