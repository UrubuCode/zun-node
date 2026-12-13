// What src/web/streams.ts (Node.js 25's lib/internal/webstreams as it is) asks
// of `stream`, `buffer`, `zlib` and the C++ bindings.

__webDefine("buffer", function (module: any): void {
  module.exports = { Buffer: Buffer };
});

__webDefine("stream", function (module: any): void {
  module.exports = __node_stream;
});

__webDefine("zlib", function (module: any): void {
  module.exports = __libModules.zlib;
});

__webDefine("internal/encoding", function (module: any): void {
  module.exports = { TextEncoder: TextEncoder, TextDecoder: TextDecoder };
});

__webDefine("internal/events/abort_listener", function (module: any): void {
  module.exports = { addAbortListener: (signal: any, f: any): any => __eventsAddAbortListener(signal, f) };
});

__webDefine("internal/streams/end-of-stream", function (module: any): void {
  module.exports = (stream: any, options: any, callback?: any): any => __sEos(stream, options, callback);
});

__webDefine("internal/streams/utils", function (module: any): void {
  module.exports = {
    isDestroyed: (s: any): any => __sIsDestroyed(s),
    isReadable: (s: any): any => __sIsReadable(s),
    isWritable: (s: any): any => __sIsWritable(s),
    isWritableEnded: (s: any): any => __sIsWritableEnded(s),
    kIsDisturbed: Symbol.for("nodejs.stream.disturbed"),
    kIsErrored: Symbol.for("nodejs.stream.errored"),
    kIsReadable: Symbol.for("nodejs.stream.readable"),
    kIsClosedPromise: Symbol.for("nodejs.webstream.isClosedPromise"),
    kControllerErrorFunction: Symbol.for("nodejs.webstream.controllerErrorFunction"),
  };
});

__webBindings.buffer = {
  copyArrayBuffer(to: any, toIndex: number, from: any, fromIndex: number, count: number): void {
    new Uint8Array(to, toIndex, count).set(new Uint8Array(from, fromIndex, count));
  },
};
// Only promises made by the `PromiseWithResolvers` of src/web/runtime.ts are
// ever asked about.
__webBindings.util.getPromiseDetails = (promise: any): any => [__webPending.has(promise) ? 0 : 1];
__webBindings.uv = { UV_EOF: -4095 };
__webBindings.constants = {
  zlib: {
    Z_ERRNO: -1, Z_STREAM_ERROR: -2, Z_DATA_ERROR: -3, Z_MEM_ERROR: -4, Z_BUF_ERROR: -5, Z_VERSION_ERROR: -6,
  },
};
__webBindings.stream_wrap = {
  WriteWrap: class WriteWrap {},
  ShutdownWrap: class ShutdownWrap {},
  kReadBytesOrError: 0,
  kLastWriteWasAsync: 2,
  streamBaseState: [0, 0, 0, 0, 0],
};
__webRequire("internal/util").normalizeEncoding = (e: any): any =>
  Buffer.isEncoding(e) ? String(e).toLowerCase() : undefined;
