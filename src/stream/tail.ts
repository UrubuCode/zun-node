// The names the rest of the library knows the streams by, over src/stream/node.ts.

const __streamNode: any = __webRequire("stream");
const Stream: any = __streamNode;
const Readable: any = __streamNode.Readable;
const Writable: any = __streamNode.Writable;
const Duplex: any = __streamNode.Duplex;
const Transform: any = __streamNode.Transform;
const PassThrough: any = __streamNode.PassThrough;
const __node_stream_promises: any = __webRequire("stream/promises");
const __node_internal_streams_add_abort_signal: any = __webRequire("internal/streams/add-abort-signal");
const __streamUtils: any = __webRequire("internal/streams/utils");

// The hooks an owner gives a stream it built.
function __sSetOptFn(stream: any, name: string, fn: any): void {
  stream["_" + name] = fn;
}
function __sEos(stream: any, options?: any, callback?: any): any {
  return __streamNode.finished(stream, options, callback);
}
function __sErrorOrDestroy(stream: any, err: any, sync?: any): void {
  __webRequire("internal/streams/destroy").errorOrDestroy(stream, err, sync);
}
function __sGetDefaultHighWaterMark(objectMode?: any): number {
  return __streamNode.getDefaultHighWaterMark(objectMode);
}
function __sIsDestroyed(stream: any): any {
  return __streamUtils.isDestroyed(stream);
}
function __sIsReadable(stream: any): any {
  return __streamUtils.isReadable(stream);
}
function __sIsWritable(stream: any): any {
  return __streamUtils.isWritable(stream);
}
function __sIsWritableEnded(stream: any): any {
  return __streamUtils.isWritableEnded(stream);
}

// `stream/web`: the WHATWG classes Node re-exports from `node:stream/web`. The
// engine has none of them, so the module object exists (a test may require it)
// with every member absent, which is the honest report.
const __node_stream_web: any = {
  ReadableStream: undefined,
  ReadableStreamDefaultReader: undefined,
  ReadableStreamBYOBReader: undefined,
  ReadableStreamDefaultController: undefined,
  ReadableByteStreamController: undefined,
  ReadableStreamBYOBRequest: undefined,
  WritableStream: undefined,
  WritableStreamDefaultWriter: undefined,
  WritableStreamDefaultController: undefined,
  TransformStream: undefined,
  TransformStreamDefaultController: undefined,
  ByteLengthQueuingStrategy: undefined,
  CountQueuingStrategy: undefined,
  TextEncoderStream: undefined,
  TextDecoderStream: undefined,
  CompressionStream: undefined,
  DecompressionStream: undefined,
};

// `stream/consumers`, after Node's lib/stream/consumers.js: over a Node stream,
// a web stream or any async iterable.
async function __sConsumeChunks(stream: any): Promise<any> {
  const chunks: any[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

async function __sConsumeText(stream: any): Promise<any> {
  const decoder: any = new TextDecoder();
  let out: string = "";
  for await (const chunk of stream) {
    if (typeof chunk === "string") out += chunk;
    else out += decoder.decode(chunk, { stream: true });
  }
  return out + decoder.decode();
}

async function __sConsumeBlob(stream: any): Promise<any> {
  const chunks: any[] = await __sConsumeChunks(stream);
  return new (__libModules.blob.Blob)(chunks);
}

const __node_stream_consumers: any = {
  async arrayBuffer(stream: any): Promise<any> {
    const whole: any = await __sConsumeBlob(stream);
    return whole.arrayBuffer();
  },
  async blob(stream: any): Promise<any> {
    return __sConsumeBlob(stream);
  },
  async buffer(stream: any): Promise<any> {
    const whole: any = await __node_stream_consumers.arrayBuffer(stream);
    return Buffer.from(whole);
  },
  async text(stream: any): Promise<any> {
    return __sConsumeText(stream);
  },
  async json(stream: any): Promise<any> {
    return JSON.parse(await __sConsumeText(stream));
  },
};

// ---------------------------------------------------------------------------
// process.stdout / process.stderr
// ---------------------------------------------------------------------------

// `getStdout`/`getStderr` of `lib/internal/bootstrap/switches/is_main_thread.js`:
// a stream over a standard descriptor. Writes are synchronous, and destroying
// it reports `'close'` but leaves the descriptor usable.
class __SStdio extends __node_stream.Writable {
  fd: any = 1;
  _isStdio: any = true;
  isTTY: any = false;
  columns: any = undefined;
  rows: any = undefined;
  // Node's are sockets or terminals whose readable side is off.
  readable: any = false;

  constructor(fd: number) {
    super({ decodeStrings: false, emitClose: false });
    this.fd = fd;
    const self: any = this;
    __sSetOptFn(self, "write", function (chunk: any, encoding: any, cb: any): void {
      __processStdioWrite(fd, chunk, encoding);
      cb(null);
    });
    __sSetOptFn(self, "destroy", function (err: any, cb: any): void {
      cb(err);
      const state: any = self._writableState;
      state.destroyed = false;
      state.closed = false;
      state.errored = null;
      process.nextTick(__sEmitCloseAlways, self);
    });
  }

  destroySoon(err?: any): any {
    return this.destroy(err);
  }

  setEncoding(encoding?: any): any {
    return this;
  }

  ref(): any {
    return this;
  }

  unref(): any {
    return this;
  }
}

function __sEmitCloseAlways(stream: any): void {
  stream.emit("close");
}

__processInstallStdio(new __SStdio(1), new __SStdio(2));
