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

const parseIPv4Int = (input: string): number => {
  let octet = 0;
  let res = 0;
  let shift = 24;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    if (c === 46 /* '.' */) {
      res |= octet << shift;
      octet = 0;
      shift -= 8;
    } else {
      octet = octet * 10 + (c - 48);
    }
  }
  return res | octet;
};

const parseIPv4 = (input: string): number[] => {
  const n = parseIPv4Int(input);
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
};

const parseIPv6Into = (input: string, out: Uint8Array | number[]): void => {
  const len = input.length;
  let outPos = 0;
  let compressPos = -1;
  let i = 0;

  while (i < len) {
    const c0 = input.charCodeAt(i);
    if (c0 === 37 /* '%' */) {
      break;
    }
    if (c0 === 58 /* ':' */) {
      if (i + 1 < len && input.charCodeAt(i + 1) === 58) {
        compressPos = outPos;
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    const start = i;
    let val = 0;
    let isV4 = false;

    while (i < len) {
      const c = input.charCodeAt(i);
      if (c === 58 /* ':' */ || c === 37 /* '%' */) {
        break;
      }
      if (c === 46 /* '.' */) {
        isV4 = true;
        break;
      }
      if (c >= 48 && c <= 57) {
        val = (val << 4) | (c - 48);
      } else if (c >= 97 && c <= 102) {
        val = (val << 4) | (c - 87);
      } else if (c >= 65 && c <= 70) {
        val = (val << 4) | (c - 55);
      }
      i++;
    }

    if (isV4) {
      let octet = 0;
      for (let j = start; j < len; j++) {
        const c = input.charCodeAt(j);
        if (c === 37 /* '%' */) {
          break;
        }
        if (c === 46 /* '.' */) {
          out[outPos++] = octet;
          octet = 0;
        } else {
          octet = octet * 10 + (c - 48);
        }
      }
      out[outPos++] = octet;
      break;
    }

    out[outPos++] = (val >> 8) & 0xff;
    out[outPos++] = val & 0xff;
  }

  if (compressPos !== -1) {
    const tailLen = outPos - compressPos;
    const gapEnd = 16 - tailLen;
    for (let j = tailLen - 1; j >= 0; j--) {
      out[gapEnd + j] = out[compressPos + j];
    }
    for (let j = compressPos; j < gapEnd; j++) {
      out[j] = 0;
    }
  } else {
    for (let j = outPos; j < 16; j++) {
      out[j] = 0;
    }
  }
};

const parseIPv6 = (input: string): number[] => {
  const addr = new Array<number>(16);
  parseIPv6Into(input, addr);
  return addr;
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
  parseIPv4Int,
  parseIPv6Into,
  validate,
};
