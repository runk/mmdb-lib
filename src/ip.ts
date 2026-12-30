// Borrowed from https://github.com/nodejs/node/blob/main/lib/internal/net.js
// IPv4 Segment
const v4Seg = '(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])';
const v4Str = `(?:${v4Seg}\\.){3}${v4Seg}`;
const IPv4Reg = new RegExp(`^${v4Str}$`);

// IPv6 Segment
const v6Seg = '(?:[0-9a-fA-F]{1,4})';
const IPv6Reg = new RegExp(
  '^(?:' +
    `(?:${v6Seg}:){7}(?:${v6Seg}|:)|` +
    `(?:${v6Seg}:){6}(?:${v4Str}|:${v6Seg}|:)|` +
    `(?:${v6Seg}:){5}(?::${v4Str}|(?::${v6Seg}){1,2}|:)|` +
    `(?:${v6Seg}:){4}(?:(?::${v6Seg}){0,1}:${v4Str}|(?::${v6Seg}){1,3}|:)|` +
    `(?:${v6Seg}:){3}(?:(?::${v6Seg}){0,2}:${v4Str}|(?::${v6Seg}){1,4}|:)|` +
    `(?:${v6Seg}:){2}(?:(?::${v6Seg}){0,3}:${v4Str}|(?::${v6Seg}){1,5}|:)|` +
    `(?:${v6Seg}:){1}(?:(?::${v6Seg}){0,4}:${v4Str}|(?::${v6Seg}){1,6}|:)|` +
    `(?::(?:(?::${v6Seg}){0,5}:${v4Str}|(?::${v6Seg}){1,7}|:))` +
    ')(?:%[0-9a-zA-Z-.:]{1,})?$'
);

const DOT = 46;
const COLON = 58;

// Reads four dot separated decimal octets from `start` to the end of the
// input. Returns false if there is anything else in there.
const readIPv4 = (
  input: string,
  start: number,
  addr: number[],
  pos: number
): boolean => {
  const last = pos + 3;
  let octet = 0;
  let digits = 0;

  for (let i = start; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      octet = octet * 10 + (code - 48);
      if (++digits > 3 || octet > 255) {
        return false;
      }
    } else if (code === DOT && digits > 0 && pos < last) {
      addr[pos++] = octet;
      octet = 0;
      digits = 0;
    } else {
      return false;
    }
  }

  addr[pos] = octet;
  return digits > 0 && pos === last;
};

// Parses a well-formed address in a single pass. Zone IDs, whitespace, and
// malformed input are handled by `parseIPv6Fallback`.
const parseWellFormedIPv6 = (input: string): number[] | null => {
  const addr = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const length = input.length;
  let pos = 0;
  let gap = -1; // position of the `::`
  let i = 0;

  if (input.charCodeAt(0) === COLON) {
    if (input.charCodeAt(1) !== COLON) {
      return null;
    }
    gap = 0;
    i = 2;
  }

  while (i < length) {
    const start = i;
    let group = 0;
    let code = 0;

    for (; i < length; i++) {
      code = input.charCodeAt(i);
      const lower = code | 32;
      if (code >= 48 && code <= 57) {
        group = (group << 4) | (code - 48);
      } else if (lower >= 97 && lower <= 102) {
        group = (group << 4) | (lower - 87);
      } else {
        break;
      }
    }

    if (i < length && code === DOT) {
      // ipv4 e.g. `::ffff:64.17.254.216`
      if (pos > 12 || !readIPv4(input, start, addr, pos)) {
        return null;
      }
      pos += 4;
      break;
    }

    if (i === start || i - start > 4 || pos > 14) {
      return null;
    }
    addr[pos++] = group >> 8;
    addr[pos++] = group & 0xff;

    if (i < length) {
      if (code !== COLON || ++i === length) {
        return null;
      }
      if (input.charCodeAt(i) === COLON) {
        if (gap !== -1) {
          return null;
        }
        gap = pos;
        i++;
      }
    }
  }

  if (gap === -1) {
    return pos === 16 ? addr : null;
  }
  if (pos > 14) {
    return null;
  }

  // Move everything after the `::` to the end of the address
  for (let from = pos - 1, to = 15; from >= gap; from--, to--) {
    const byte = addr[from];
    addr[from] = 0;
    addr[to] = byte;
  }
  return addr;
};

const parseIPv4 = (input: string): number[] => {
  const addr = [0, 0, 0, 0];
  if (readIPv4(input, 0, addr, 0)) {
    return addr;
  }

  const ip = input.split('.', 4);

  const o0 = parseInt(ip[0]);
  const o1 = parseInt(ip[1]);
  const o2 = parseInt(ip[2]);
  const o3 = parseInt(ip[3]);

  return [o0, o1, o2, o3];
};

const hex = (v: string): string => {
  const h = parseInt(v, 10).toString(16);
  return h.length === 2 ? h : '0' + h;
};

const parseIPv6Fallback = (input: string): number[] => {
  const zoneIndex = input.indexOf('%');
  if (zoneIndex !== -1) {
    // A zone ID can contain colons and dots. Strip it before retrying.
    input = input.slice(0, zoneIndex);
    const wellFormed = parseWellFormedIPv6(input);
    if (wellFormed) {
      return wellFormed;
    }
  }

  const addr = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  let i;
  let parsed;
  let chunk;

  // ipv4 e.g. `::ffff:64.17.254.216`
  const ip =
    input.indexOf('.') > -1
      ? input.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)/, (match, a, b, c, d) => {
          return hex(a) + hex(b) + ':' + hex(c) + hex(d);
        })
      : input;

  const [left, right] = ip.split('::', 2);

  if (left) {
    parsed = left.split(':');
    for (i = 0; i < parsed.length; i++) {
      chunk = parseInt(parsed[i], 16);
      addr[i * 2] = chunk >> 8;
      addr[i * 2 + 1] = chunk & 0xff;
    }
  }

  if (right) {
    parsed = right.split(':');
    const offset = 16 - parsed.length * 2; // 2 bytes per chunk
    for (i = 0; i < parsed.length; i++) {
      chunk = parseInt(parsed[i], 16);
      addr[offset + i * 2] = chunk >> 8;
      addr[offset + (i * 2 + 1)] = chunk & 0xff;
    }
  }

  return addr;
};

const parseIPv6 = (input: string): number[] => {
  return parseWellFormedIPv6(input) ?? parseIPv6Fallback(input);
};

const parse = (ip: string): number[] => {
  return ip.indexOf(':') === -1 ? parseIPv4(ip) : parseIPv6(ip);
};

const bitAt = (rawAddress: Buffer | number[], idx: number): number => {
  // 8 bits per octet in the buffer (>>3 is slightly faster than Math.floor(idx/8))
  const bufIdx = idx >> 3;

  // Offset within the octet (basically equivalent to 8  - (idx % 8))
  const bitIdx = 7 ^ (idx & 7);

  // Shift the offset rightwards by bitIdx bits and & it to grab the bit
  return (rawAddress[bufIdx] >>> bitIdx) & 1;
};

const validate = (ip: string): boolean => IPv4Reg.test(ip) || IPv6Reg.test(ip);

export default {
  bitAt,
  parse,
  validate,
};
