// node:trace_events, after Node 25's lib/trace_events.js.
//
// The bookkeeping is Node's: which `Tracing` objects are enabled, and what
// categories that adds up to. Nothing is traced: this engine emits no trace
// events, so `enable()` writes no `node_trace.*.log`.

class ERR_TRACE_EVENTS_CATEGORY_REQUIRED extends NodeTypeError {
  constructor() {
    super("ERR_TRACE_EVENTS_CATEGORY_REQUIRED", "At least one category is required");
  }
}

const __traceEnabled: any = new Set();

class Tracing {
  #categories: any;
  #enabled: any = false;

  constructor(categories: any) {
    this.#categories = categories;
  }

  enable(): void {
    if (this.#enabled === true) return;
    this.#enabled = true;
    __traceEnabled.add(this);
    if (__traceEnabled.size > 10) {
      process.emitWarning(
        "Possible trace_events memory leak detected. There are more than 10 enabled Tracing objects.",
      );
    }
  }

  disable(): void {
    if (this.#enabled !== true) return;
    this.#enabled = false;
    __traceEnabled.delete(this);
  }

  get enabled(): any {
    return this.#enabled;
  }

  get categories(): any {
    return this.#categories.join(",");
  }

  [Symbol.for("nodejs.util.inspect.custom")](depth: any): any {
    if (typeof depth === "number" && depth < 0) return this;
    return "Tracing " + format({ enabled: this.enabled, categories: this.categories });
  }
}

const __node_trace_events: any = {
  createTracing(options?: any): any {
    __evValidateObject(options, "options");
    const categories: any = options.categories;
    if (!Array.isArray(categories)) throw new ERR_INVALID_ARG_TYPE("options.categories", "Array", categories);
    for (let i = 0; i < categories.length; i++) {
      if (typeof categories[i] !== "string") {
        throw new ERR_INVALID_ARG_TYPE("options.categories[" + i + "]", "string", categories[i]);
      }
    }
    if (categories.length === 0) throw new ERR_TRACE_EVENTS_CATEGORY_REQUIRED();
    return new Tracing(categories);
  },
  getEnabledCategories(): any {
    const all: any = new Set();
    for (const one of __traceEnabled) for (const category of one.categories.split(",")) all.add(category);
    return all.size === 0 ? undefined : Array.from(all).sort().join(",");
  },
};
