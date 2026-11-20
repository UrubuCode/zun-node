// `test/common/net` -- the two helpers Node's `test-net-reuseport.js` (and the
// cluster/dgram reuse-port tests) take from it: `options`, the listen options
// that ask for `SO_REUSEPORT`, and `checkSupportReusePort()`, a promise that
// resolves when the platform can honour them and rejects otherwise (the test
// then skips).
//
// Node's version probes with a real `listen({ reusePort: true })`. `node:net`
// here has no `reusePort` path yet (src/io/sys.rs has the socket option, the
// listen ABI does not carry it), so the probe's honest answer is "unsupported"
// on every platform, which is also Node's answer on Windows.

const __harnessNetOptions: any = { reusePort: true };

function __harnessNetCheckSupportReusePort(): any {
  return new Promise(function (resolve: any, reject: any): void {
    reject(new Error("The `reusePort` option is not supported"));
  });
}

// Function-valued fields rather than methods: a method called through an
// `any` receiver loses a returned value of function or promise shape in this
// engine (zun#138, zun#170).
class __HarnessNet {
  options: any = __harnessNetOptions;
  checkSupportReusePort: any = __harnessNetCheckSupportReusePort;
}

const __node_harness_net: any = new __HarnessNet();
