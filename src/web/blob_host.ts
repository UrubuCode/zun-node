// The `blob` binding behind Node's `Blob` (src/web/blob.ts): a handle is the
// blob's bytes, or a stretch of a file that is read when somebody asks.

class __WebBlobHandle {
  bytes: any;
  read: any;
  size: number;

  constructor(bytes: any, read: any, size: number) {
    this.bytes = bytes;
    this.read = read;
    this.size = size;
  }

  slice(start: number, end: number): any {
    if (this.read === null) return new __WebBlobHandle(this.bytes.slice(start, end), null, end - start);
    const read: any = this.read;
    return new __WebBlobHandle(null, (from: number, to: number): any => read(start + from, start + to), end - start);
  }

  // `pull(done)`: 1 with a piece, 0 at the end, a negative errno for a failure.
  getReader(): any {
    const handle: any = this;
    let at: number = 0;
    return {
      pull(done: any): void {
        if (at >= handle.size) {
          done(0, undefined);
          return;
        }
        const to: number = Math.min(at + 65536, handle.size);
        let piece: any = undefined;
        try {
          piece = handle.read === null ? handle.bytes.slice(at, to) : handle.read(at, to);
        } catch (err: any) {
          done(-1, undefined);
          return;
        }
        at = to;
        done(1, piece.buffer);
      },
    };
  }
}

const __webObjectUrls: any = new Map();

function __webJoinBytes(parts: any[], length: number): any {
  const out: any = new Uint8Array(length);
  let at: number = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

__webBindings.blob = {
  createBlob(sources: any[], length: number): any {
    const parts: any[] = sources.map((s: any): any =>
      s instanceof __WebBlobHandle ? (s.read === null ? s.bytes : s.read(0, s.size)) : s);
    return new __WebBlobHandle(__webJoinBytes(parts, length), null, length);
  },
  concat(buffers: any[]): any {
    const parts: any[] = buffers.map((b: any): any => new Uint8Array(b));
    return __webJoinBytes(parts, parts.reduce((n: any, p: any): any => n + p.length, 0)).buffer;
  },
  // A file read in stretches; one that has changed since is an error.
  createBlobFromFilePath(path: any): any {
    const fs: any = __libModules.fs;
    let stat: any = undefined;
    try {
      stat = fs.statSync(path);
    } catch (err: any) {
      return undefined;
    }
    const size: number = Number(stat.size);
    const read = (from: number, to: number): any => {
      const now: any = fs.statSync(path);
      if (Number(now.size) !== size || Number(now.mtimeMs) !== Number(stat.mtimeMs)) throw new Error("changed");
      const fd: any = fs.openSync(path, "r");
      try {
        const out: any = new Uint8Array(to - from);
        fs.readSync(fd, out, 0, to - from, from);
        return out;
      } finally {
        fs.closeSync(fd);
      }
    };
    return [new __WebBlobHandle(null, read, size), size];
  },
  storeDataObject(id: any, handle: any, size: any, type: any): void {
    __webObjectUrls.set(id, [handle, size, type]);
  },
  getDataObject: (id: any): any => __webObjectUrls.get(id),
  revokeObjectURL(url: any): void {
    const parts: any = String(url).split(":");
    if (parts.length === 3 && parts[0] === "blob" && parts[1] === "nodedata") __webObjectUrls.delete(parts[2]);
  },
};
__webBindings.buffer.kMaxLength = 9007199254740991;

__webDefine("internal/url", function (module: any): void {
  module.exports = { URL: URL };
});
