import utils from './utils';
import { Cache } from './types';

utils.assert(
  typeof BigInt !== 'undefined',
  'Apparently you are using old version of node. Please upgrade to node 10.4.x or above.'
);

const MAX_INT_32 = 2_147_483_647;
const MAX_VALUES = 65_536;
const MAX_DEPTH = 512;
const MAX_PAYLOAD_SIZE = 2 * 1024 * 1024;

enum DataType {
  Extended = 0,
  Pointer = 1,
  Utf8String = 2,
  Double = 3,
  Bytes = 4,
  Uint16 = 5,
  Uint32 = 6,
  Map = 7,
  Int32 = 8,
  Uint64 = 9,
  Uint128 = 10,
  Array = 11,
  Container = 12,
  EndMarker = 13,
  Boolean = 14,
  Float = 15,
}

const pointerValueOffset = [0, 2048, 526336, 0];

interface Cursor {
  value: any;
  offset: number;
}

interface DecodeBudget {
  values: number;
  payloadSize: number;
}

const noCache: Cache = {
  get: () => undefined,
  set: () => undefined,
};

const cursor = (value: any, offset: number): Cursor => ({ value, offset });

export default class Decoder {
  public telemetry: Record<string, any> = {};
  private db: Buffer;
  private baseOffset: number;
  private cache: Cache;
  // Where the last decoded value ends. Kept here, so that nested values can be
  // returned as they are, without wrapping each one in a cursor.
  private endOffset = 0;

  constructor(db: Buffer, baseOffset = 0, cache: Cache = noCache) {
    utils.assert(Boolean(db), 'Database buffer is required');
    this.db = db;
    this.baseOffset = baseOffset;
    this.cache = cache;
  }

  public decode(offset: number): Cursor {
    const value = this.decodeValue(offset, { values: 0, payloadSize: 0 }, 0);
    return cursor(value, this.endOffset);
  }

  private decodeValue(
    offset: number,
    budget: DecodeBudget,
    depth: number,
    countValue = true
  ): any {
    if (countValue && ++budget.values > MAX_VALUES) {
      throw new Error('MaxMind DB decode limit exceeded: too many values');
    }

    let tmp: any;
    const ctrlByte = this.db[offset++];
    let type = ctrlByte >> 5;

    if (type === DataType.Pointer) {
      tmp = this.decodePointer(ctrlByte, offset);
      if (this.db[tmp.value] >> 5 === DataType.Pointer) {
        throw new Error('Invalid MaxMind DB pointer to pointer');
      }
      const value = this.decodePointerValue(tmp.value, budget, depth);
      this.endOffset = tmp.offset;
      return value;
    }

    if (type === DataType.Extended) {
      tmp = this.db[offset] + 7;
      if (tmp < 8) {
        throw new Error(
          'Invalid Extended Type at offset ' + offset + ' val ' + tmp
        );
      }

      type = tmp;
      offset++;
    }

    const shortSize = ctrlByte & 0x1f;
    if (shortSize < 29) {
      return this.decodeByType(type, offset, shortSize, budget, depth);
    }

    const size = this.sizeFromCtrlByte(ctrlByte, offset);
    return this.decodeByType(type, size.offset, size.value, budget, depth);
  }

  public decodeFast(offset: number) {
    const cached = this.cache.get(offset);
    if (cached) {
      return cached;
    }

    const result = this.decode(offset);
    this.cache.set(offset, result);
    return result;
  }

  private decodePointerValue(
    offset: number,
    budget: DecodeBudget,
    depth: number
  ): any {
    if (this.cache === noCache) {
      return this.decodeValue(offset, budget, depth, false);
    }

    const cached = this.cache.get(offset);
    if (cached) {
      return cached.value;
    }

    const value = this.decodeValue(offset, budget, depth, false);
    this.cache.set(offset, cursor(value, this.endOffset));
    return value;
  }

  private decodeByType(
    type: DataType,
    offset: number,
    size: number,
    budget: DecodeBudget,
    depth: number
  ): any {
    this.endOffset = offset + size;

    // ipv4 types occurrence stats:
    // 3618591 x utf8_string
    // 448163 x map
    // 175085 x uint32
    // 83040 x double
    // 24745 x array
    // 3 x uint16
    // 1 x uint64
    // 14 x boolean
    switch (type) {
      case DataType.Utf8String:
        this.consumePayload(budget, size);
        return this.decodeString(offset, size);
      case DataType.Map:
        return this.decodeMap(size, offset, budget, depth);
      case DataType.Uint32:
        return this.decodeUint(offset, size);
      case DataType.Double:
        return this.decodeDouble(offset);
      case DataType.Array:
        return this.decodeArray(size, offset, budget, depth);
      case DataType.Boolean:
        this.endOffset = offset;
        return this.decodeBoolean(size);
      case DataType.Float:
        return this.decodeFloat(offset);
      case DataType.Bytes:
        this.consumePayload(budget, size);
        return this.decodeBytes(offset, size);
      case DataType.Uint16:
        return this.decodeUint(offset, size);
      case DataType.Int32:
        return this.decodeInt32(offset, size);
      case DataType.Uint64:
        return this.decodeBigUint(offset, size);
      case DataType.Uint128:
        return this.decodeBigUint(offset, size);
    }

    throw new Error('Unknown type ' + type + ' at offset ' + offset);
  }

  private consumePayload(budget: DecodeBudget, size: number) {
    budget.payloadSize += size;
    if (budget.payloadSize > MAX_PAYLOAD_SIZE) {
      throw new Error(
        'MaxMind DB decode limit exceeded: string/byte payload is too large'
      );
    }
  }

  private sizeFromCtrlByte(ctrlByte: number, offset: number): Cursor {
    // The first three bits of the control byte tell you what type the field is. If
    // these bits are all 0, then this is an "extended" type, which means that the
    // *next* byte contains the actual type. Otherwise, the first three bits will
    // contain a number from 1 to 7, the actual type for the field.
    // var type = ctrlByte >> 3;

    // The next five bits in the control byte tell you how long the data field's
    // payload is, except for maps and pointers. Maps and pointers use this size
    // information a bit differently.``

    const size = ctrlByte & 0x1f;

    // If the five bits are smaller than 29, then those bits are the payload size in
    // bytes. For example:
    //   01000010          UTF-8 string - 2 bytes long
    //   01011100          UTF-8 string - 28 bytes long
    //   11000001          unsigned 32-bit int - 1 byte long
    //   00000011 00000011 unsigned 128-bit int - 3 bytes long
    if (size < 29) {
      return cursor(size, offset);
    }

    // If the value is 29, then the size is 29 + *the next byte after the type
    // specifying bytes as an unsigned integer*.
    if (size === 29) {
      return cursor(29 + this.db[offset], offset + 1);
    }

    // If the value is 30, then the size is 285 + *the next two bytes after the type
    // specifying bytes as a single unsigned integer*.
    if (size === 30) {
      return cursor(285 + this.db.readUInt16BE(offset), offset + 2);
    }

    // At this point `size` is always 31.
    // If the value is 31, then the size is 65,821 + *the next three bytes after the
    // type specifying bytes as a single unsigned integer*.
    return cursor(65821 + this.db.readUIntBE(offset, 3), offset + 3);
  }

  private decodeBytes(offset: number, size: number): Buffer {
    return this.db.subarray(offset, offset + size);
  }

  private decodePointer(ctrlByte: number, offset: number): Cursor {
    // Pointers use the last five bits in the control byte to calculate the pointer value.

    // To calculate the pointer value, we start by subdividing the five bits into two
    // groups. The first two bits indicate the size, and the next three bits are part
    // of the value, so we end up with a control byte breaking down like this:
    // 001SSVVV.
    const pointerSize = (ctrlByte >> 3) & 3;

    const pointer = this.baseOffset + pointerValueOffset[pointerSize];
    let packed = 0;

    // The size can be 0, 1, 2, or 3.

    // If the size is 0, the pointer is built by appending the next byte to the last
    // three bits to produce an 11-bit value.
    if (pointerSize === 0) {
      packed = ((ctrlByte & 7) << 8) | this.db[offset];

      // If the size is 1, the pointer is built by appending the next two bytes to the
      // last three bits to produce a 19-bit value + 2048.
    } else if (pointerSize === 1) {
      packed = ((ctrlByte & 7) << 16) | this.db.readUInt16BE(offset);

      // If the size is 2, the pointer is built by appending the next three bytes to the
      // last three bits to produce a 27-bit value + 526336.
    } else if (pointerSize === 2) {
      packed = ((ctrlByte & 7) << 24) | this.db.readUIntBE(offset, 3);

      // At next point `size` is always 3.
      // Finally, if the size is 3, the pointer's value is contained in the next four
      // bytes as a 32-bit value. In this case, the last three bits of the control byte
      // are ignored.
    } else {
      packed = this.db.readUInt32BE(offset);
    }

    offset += pointerSize + 1;
    return cursor(pointer + packed, offset);
  }

  private decodeArray(
    size: number,
    offset: number,
    budget: DecodeBudget,
    depth: number
  ): any[] {
    this.checkContainer(size, budget, depth);
    const array = new Array(size);
    this.endOffset = offset;

    for (let i = 0; i < size; i++) {
      array[i] = this.decodeValue(this.endOffset, budget, depth + 1);
    }

    return array;
  }

  private decodeBoolean(size: number) {
    return size !== 0;
  }

  private decodeDouble(offset: number) {
    return this.db.readDoubleBE(offset);
  }

  private decodeFloat(offset: number) {
    return this.db.readFloatBE(offset);
  }

  private decodeMap(
    size: number,
    offset: number,
    budget: DecodeBudget,
    depth: number
  ) {
    this.checkContainer(size * 2, budget, depth);
    const map: Record<string, any> = {};
    this.endOffset = offset;

    for (let i = 0; i < size; i++) {
      const key = this.decodeValue(this.endOffset, budget, depth + 1);
      map[key] = this.decodeValue(this.endOffset, budget, depth + 1);
    }

    return map;
  }

  private checkContainer(
    childValues: number,
    budget: DecodeBudget,
    depth: number
  ) {
    if (depth >= MAX_DEPTH) {
      throw new Error('MaxMind DB decode limit exceeded: nesting is too deep');
    }
    if (childValues > MAX_VALUES - budget.values) {
      throw new Error('MaxMind DB decode limit exceeded: too many values');
    }
  }

  private decodeInt32(offset: number, size: number) {
    if (size === 0) {
      return 0;
    }
    if (size < 4) {
      return this.db.readUIntBE(offset, size);
    }
    return this.db.readInt32BE(offset);
  }

  private decodeUint(offset: number, size: number): number {
    if (size === 0) {
      return 0;
    }
    if (size <= 4) {
      return this.db.readUIntBE(offset, size);
    }

    throw new Error(`Invalid size for unsigned integer: ${size}`);
  }

  private decodeString(offset: number, size: number) {
    const newOffset = offset + size;
    return newOffset >= MAX_INT_32
      ? this.db.subarray(offset, newOffset).toString('utf8')
      : this.db.toString('utf8', offset, newOffset);
  }

  private decodeBigUint(offset: number, size: number): bigint {
    if (size > 16) {
      throw new Error(`Invalid size for big unsigned integer: ${size}`);
    }

    let integer = 0n;
    for (let i = 0; i < size; i++) {
      integer <<= 8n;
      integer |= BigInt(this.db.readUInt8(offset + i));
    }
    return integer;
  }
}
