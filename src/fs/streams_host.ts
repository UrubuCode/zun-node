// What Node 25's lib/internal/fs/streams.js (src/fs/streams.ts, compiled as it
// is) asks of the rest.

__webDefine("fs", function (module: any): void {
  module.exports = fs;
});

// A stream over a FileHandle keeps it from being closed under it.
const __fsHandleRef: any = Symbol("kRef");
const __fsHandleUnref: any = Symbol("kUnref");
(FileHandle.prototype as any)[__fsHandleRef] = function (this: any): void {
  this._fhRef();
};
(FileHandle.prototype as any)[__fsHandleUnref] = function (this: any): void {
  this._fhUnref();
};
__webDefine("internal/fs/promises", function (module: any): void {
  module.exports = { kRef: __fsHandleRef, kUnref: __fsHandleUnref, FileHandle: FileHandle };
});

__webDefine("internal/fs/utils", function (module: any): void {
  module.exports = {
    copyObject(source: any): any {
      const target: any = {};
      for (const key in source) target[key] = source[key];
      return target;
    },
    // The object given, once it is found right: what it inherits counts.
    getOptions(options: any, defaults: any): any {
      const read: any = __fsGetOptions(options, defaults === undefined ? {} : defaults);
      return options !== null && typeof options === "object" ? options : read;
    },
    getValidatedFd: (fd: any, name: any): any => __fsGetValidatedFd(fd, name),
    validatePath: (path: any, name: any): void => {
      __fsGetValidatedPath(path, name);
    },
  };
});

__webRequire("internal/url").toPathIfFileURL = (path: any): any => (__fsIsUrl(path) ? __fsUrlToPath(path) : path);

if (__webCodes.ERR_SYSTEM_ERROR === undefined) __webCode("ERR_SYSTEM_ERROR", (message: any): any => message, NodeError);
if (__webPrim.FunctionPrototypeBind === undefined) __webPrim.FunctionPrototypeBind = (f: any, self: any, ...args: any[]): any => f.bind(self, ...args);
if (__webPrim.MathMin === undefined) __webPrim.MathMin = (a: any, b: any): any => Math.min(a, b);
if (__webPrim.Array === undefined) __webPrim.Array = Array;
