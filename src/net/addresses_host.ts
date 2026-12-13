// The `block_list` binding under Node's SocketAddress and BlockList
// (src/net/addresses.ts): an address as its big-endian bytes, and the rules.

const __NET_AF_INET: number = 2;
const __NET_AF_INET6: number = 10;

// The text `inet_ntop` gives: the longest run of zero groups is `::`.
function __netAddressText(bytes: any, family: number): string {
  if (family === __NET_AF_INET) return bytes.join(".");
  const groups: number[] = [];
  for (let i: number = 0; i < 16; i += 2) groups.push(Number(bytes[i]) * 256 + Number(bytes[i + 1]));
  let best: number = -1;
  let most: number = 1;
  for (let i: number = 0; i < 8; i++) {
    let n: number = 0;
    while (i + n < 8 && groups[i + n] === 0) n++;
    if (n > most) {
      best = i;
      most = n;
    }
  }
  const mapped: boolean = best === 0 && ((most === 5 && groups[5] === 0xffff) || (most === 6 && groups[6] !== 0));
  if (mapped) return (most === 5 ? "::ffff:" : "::") + bytes.slice(12).join(".");
  const hex = (list: number[]): string => list.map((g: number): string => g.toString(16)).join(":");
  return best === -1 ? hex(groups) : hex(groups.slice(0, best)) + "::" + hex(groups.slice(best + most));
}

class __NetAddressHandle {
  bytes: any;
  kind: number;
  portNumber: number;
  flow: number;

  constructor(address: any, port: any, family: any, flowlabel: any) {
    const parsed: any = __netAddressBytes(address, family === __NET_AF_INET ? "ipv4" : "ipv6");
    if (parsed === null) throw new NodeError("ERR_INVALID_ADDRESS", "Invalid address");
    this.bytes = parsed.bytes;
    this.kind = family;
    this.portNumber = port;
    this.flow = family === __NET_AF_INET ? 0 : flowlabel;
  }

  detail(into: any): any {
    into.address = __netAddressText(this.bytes, this.kind);
    into.port = this.portNumber;
    into.family = this.kind;
    into.flowlabel = this.flow;
    return into;
  }

  flowlabel(): number {
    return this.flow;
  }
}

// An IPv4 address written in IPv6 (`::ffff:1.2.3.4`) is that IPv4 address.
function __netPlainBytes(handle: any): any {
  const b: any = handle.bytes;
  if (b.length === 4) return b;
  for (let i: number = 0; i < 10; i++) if (Number(b[i]) !== 0) return b;
  return Number(b[10]) === 255 && Number(b[11]) === 255 ? b.slice(12) : b;
}

class __NetBlockListHandle {
  list: any[] = [];

  add(text: string, family: number, matches: any): void {
    // The newest rule is listed first.
    this.list.unshift({ text: text.replace("%", family === __NET_AF_INET ? "IPv4" : "IPv6"), matches: matches });
  }

  addAddress(one: any): void {
    const own: any = __netPlainBytes(one);
    this.add("Address: % " + __netAddressText(one.bytes, one.kind), one.kind, (b: any): boolean =>
      b.length === own.length && __netCompareBytes(b, own) === 0);
  }

  addRange(from: any, to: any): boolean {
    const low: any = __netPlainBytes(from);
    const high: any = __netPlainBytes(to);
    if (low.length !== high.length || __netCompareBytes(low, high) > 0) return false;
    this.add("Range: % " + __netAddressText(from.bytes, from.kind) + "-" + __netAddressText(to.bytes, to.kind), from.kind,
      (b: any): boolean => b.length === low.length && __netCompareBytes(b, low) >= 0 && __netCompareBytes(b, high) <= 0);
    return true;
  }

  addSubnet(network: any, prefix: any): void {
    const own: any = network.bytes;
    this.add("Subnet: % " + __netAddressText(own, network.kind) + "/" + String(prefix), network.kind, (b: any, raw: any): boolean => {
      const bytes: any = b.length === own.length ? b : raw;
      return bytes.length === own.length && __netSamePrefix(bytes, own, Number(prefix));
    });
  }

  check(one: any): boolean {
    const bytes: any = __netPlainBytes(one);
    for (const rule of this.list) if (rule.matches(bytes, one.bytes) === true) return true;
    return false;
  }

  getRules(): any[] {
    return this.list.map((rule: any): any => rule.text);
  }
}

__webBindings.block_list = {
  AF_INET: __NET_AF_INET,
  AF_INET6: __NET_AF_INET6,
  BlockList: __NetBlockListHandle,
  SocketAddress: __NetAddressHandle,
};
