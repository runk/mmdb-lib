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
  private hasCache: boolean;
  private cursorOffset = 0;
  private budget: DecodeBudget = { values: 0, payloadSize: 0 };

  constructor(db: Buffer, baseOffset = 0, cache: Cache = noCache) {
    utils.assert(Boolean(db), 'Database buffer is required');
    this.db = db;
    this.baseOffset = baseOffset;
    this.cache = cache;
    this.hasCache = cache !== noCache;
  }

  public decode(offset: number): Cursor {
    const budget = this.budget;
    budget.values = 0;
    budget.payloadSize = 0;
    const value = this.decodeValueRaw(offset, budget, 0, true);
    return cursor(value, this.cursorOffset);
  }

  public decodeFast(offset: number): Cursor {
    if (!this.hasCache) {
      return this.decode(offset);
    }

    const cached = this.cache.get(offset);
    if (cached) {
      return cached;
    }

    const result = this.decode(offset);
    this.cache.set(offset, result);
    return result;
  }

  public decodeFastValue(offset: number): any {
    if (this.hasCache) {
      const cached = this.cache.get(offset);
      if (cached) {
        return cached.value;
      }

      const result = this.decode(offset);
      this.cache.set(offset, result);
      return result.value;
    }

    const budget = this.budget;
    budget.values = 0;
    budget.payloadSize = 0;
    return this.decodeValueRaw(offset, budget, 0, true);
  }

  private decodeValueRaw(
    offset: number,
    budget: DecodeBudget,
    depth: number,
    countValue: boolean
  ): any {
    if (countValue && ++budget.values > MAX_VALUES) {
      throw new Error('MaxMind DB decode limit exceeded: too many values');
    }

    const db = this.db;
    const ctrlByte = db[offset++];
    let type = ctrlByte >> 5;

    if (type === DataType.Pointer) {
      const pointerSize = (ctrlByte >> 3) & 3;
      let ptr = this.baseOffset + pointerValueOffset[pointerSize];
      if (pointerSize === 0) {
        ptr += ((ctrlByte & 7) << 8) | db[offset];
        offset += 1;
      } else if (pointerSize === 1) {
        ptr += ((ctrlByte & 7) << 16) | (db[offset] << 8) | db[offset + 1];
        offset += 2;
      } else if (pointerSize === 2) {
        ptr +=
          ((ctrlByte & 7) << 24) |
          (db[offset] << 16) |
          (db[offset + 1] << 8) |
          db[offset + 2];
        offset += 3;
      } else {
        ptr +=
          ((db[offset] << 24) |
            (db[offset + 1] << 16) |
            (db[offset + 2] << 8) |
            db[offset + 3]) >>>
          0;
        offset += 4;
      }

      if (db[ptr] >> 5 === DataType.Pointer) {
        throw new Error('Invalid MaxMind DB pointer to pointer');
      }

      const value = this.decodePointerTarget(ptr, budget, depth);
      this.cursorOffset = offset;
      return value;
    }

    if (type === DataType.Extended) {
      const extended = db[offset] + 7;
      if (extended < 8) {
        throw new Error(
          'Invalid Extended Type at offset ' + offset + ' val ' + extended
        );
      }

      type = extended;
      offset++;
    }

    let size = ctrlByte & 0x1f;
    if (size >= 29) {
      if (size === 29) {
        size = 29 + db[offset++];
      } else if (size === 30) {
        size = 285 + ((db[offset] << 8) | db[offset + 1]);
        offset += 2;
      } else {
        size =
          65821 + ((db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2]);
        offset += 3;
      }
    }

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
      case DataType.Utf8String: {
        this.consumePayload(budget, size);
        const newOffset = offset + size;
        this.cursorOffset = newOffset;
        if (size === 0) {
          return '';
        }
        return newOffset >= MAX_INT_32
          ? db.subarray(offset, newOffset).toString('utf8')
          : db.toString('utf8', offset, newOffset);
      }
      case DataType.Map: {
        this.checkContainer(size * 2, budget, depth);
        const map: Record<string, any> = {};
        const nextDepth = depth + 1;
        for (let i = 0; i < size; i++) {
          const key = this.decodeValueRaw(offset, budget, nextDepth, true);
          const val = this.decodeValueRaw(
            this.cursorOffset,
            budget,
            nextDepth,
            true
          );
          offset = this.cursorOffset;
          map[key] = val;
        }
        this.cursorOffset = offset;
        return map;
      }
      case DataType.Uint32:
      case DataType.Uint16:
        this.cursorOffset = offset + size;
        return this.decodeUint(offset, size);
      case DataType.Double:
        this.cursorOffset = offset + size;
        return db.readDoubleBE(offset);
      case DataType.Array: {
        this.checkContainer(size, budget, depth);
        const array = new Array(size);
        const nextDepth = depth + 1;
        for (let i = 0; i < size; i++) {
          array[i] = this.decodeValueRaw(offset, budget, nextDepth, true);
          offset = this.cursorOffset;
        }
        this.cursorOffset = offset;
        return array;
      }
      case DataType.Boolean:
        this.cursorOffset = offset;
        return size !== 0;
      case DataType.Float:
        this.cursorOffset = offset + size;
        return db.readFloatBE(offset);
      case DataType.Bytes:
        this.consumePayload(budget, size);
        this.cursorOffset = offset + size;
        return db.subarray(offset, offset + size);
      case DataType.Int32:
        this.cursorOffset = offset + size;
        return this.decodeInt32(offset, size);
      case DataType.Uint64:
      case DataType.Uint128:
        this.cursorOffset = offset + size;
        return this.decodeBigUint(offset, size);
    }

    throw new Error('Unknown type ' + type + ' at offset ' + offset);
  }

  private decodePointerTarget(
    offset: number,
    budget: DecodeBudget,
    depth: number
  ): any {
    if (!this.hasCache) {
      return this.decodeValueRaw(offset, budget, depth, false);
    }

    const cached = this.cache.get(offset);
    if (cached) {
      return cached.value;
    }

    const value = this.decodeValueRaw(offset, budget, depth, false);
    this.cache.set(offset, cursor(value, this.cursorOffset));
    return value;
  }

  private decodeByType(
    type: DataType,
    offset: number,
    size: number,
    budget: DecodeBudget = { values: 0, payloadSize: 0 },
    depth = 0
  ): Cursor {
    const newOffset = offset + size;

    switch (type) {
      case DataType.Utf8String:
        this.consumePayload(budget, size);
        return cursor(this.decodeString(offset, size), newOffset);
      case DataType.Map: {
        this.checkContainer(size * 2, budget, depth);
        const map: Record<string, any> = {};
        for (let i = 0; i < size; i++) {
          const key = this.decodeValueRaw(offset, budget, depth + 1, true);
          const val = this.decodeValueRaw(
            this.cursorOffset,
            budget,
            depth + 1,
            true
          );
          offset = this.cursorOffset;
          map[key] = val;
        }
        return cursor(map, offset);
      }
      case DataType.Uint32:
      case DataType.Uint16:
        return cursor(this.decodeUint(offset, size), newOffset);
      case DataType.Double:
        return cursor(this.db.readDoubleBE(offset), newOffset);
      case DataType.Array: {
        this.checkContainer(size, budget, depth);
        const array = new Array(size);
        for (let i = 0; i < size; i++) {
          array[i] = this.decodeValueRaw(offset, budget, depth + 1, true);
          offset = this.cursorOffset;
        }
        return cursor(array, offset);
      }
      case DataType.Boolean:
        return cursor(size !== 0, offset);
      case DataType.Float:
        return cursor(this.db.readFloatBE(offset), newOffset);
      case DataType.Bytes:
        this.consumePayload(budget, size);
        return cursor(this.db.subarray(offset, offset + size), newOffset);
      case DataType.Int32:
        return cursor(this.decodeInt32(offset, size), newOffset);
      case DataType.Uint64:
      case DataType.Uint128:
        return cursor(this.decodeBigUint(offset, size), newOffset);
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
    const size = ctrlByte & 0x1f;

    if (size < 29) {
      return cursor(size, offset);
    }

    if (size === 29) {
      return cursor(29 + this.db[offset], offset + 1);
    }

    if (size === 30) {
      return cursor(
        285 + ((this.db[offset] << 8) | this.db[offset + 1]),
        offset + 2
      );
    }

    return cursor(
      65821 +
        ((this.db[offset] << 16) |
          (this.db[offset + 1] << 8) |
          this.db[offset + 2]),
      offset + 3
    );
  }

  private decodePointer(ctrlByte: number, offset: number): Cursor {
    const db = this.db;
    const pointerSize = (ctrlByte >> 3) & 3;
    const pointer = this.baseOffset + pointerValueOffset[pointerSize];
    let packed = 0;

    if (pointerSize === 0) {
      packed = ((ctrlByte & 7) << 8) | db[offset];
    } else if (pointerSize === 1) {
      packed = ((ctrlByte & 7) << 16) | (db[offset] << 8) | db[offset + 1];
    } else if (pointerSize === 2) {
      packed =
        ((ctrlByte & 7) << 24) |
        (db[offset] << 16) |
        (db[offset + 1] << 8) |
        db[offset + 2];
    } else {
      packed =
        ((db[offset] << 24) |
          (db[offset + 1] << 16) |
          (db[offset + 2] << 8) |
          db[offset + 3]) >>>
        0;
    }

    offset += pointerSize + 1;
    return cursor(pointer + packed, offset);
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
    const db = this.db;
    switch (size) {
      case 0:
        return 0;
      case 1:
        return db[offset];
      case 2:
        return (db[offset] << 8) | db[offset + 1];
      case 3:
        return (db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2];
      case 4:
        return (
          (db[offset] << 24) |
          (db[offset + 1] << 16) |
          (db[offset + 2] << 8) |
          db[offset + 3]
        );
      default:
        return db.readInt32BE(offset);
    }
  }

  private decodeUint(offset: number, size: number): number {
    const db = this.db;
    switch (size) {
      case 0:
        return 0;
      case 1:
        return db[offset];
      case 2:
        return (db[offset] << 8) | db[offset + 1];
      case 3:
        return (db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2];
      case 4:
        return (
          ((db[offset] << 24) |
            (db[offset + 1] << 16) |
            (db[offset + 2] << 8) |
            db[offset + 3]) >>>
          0
        );
      default:
        throw new Error(`Invalid size for unsigned integer: ${size}`);
    }
  }

  private decodeString(offset: number, size: number) {
    if (size === 0) {
      return '';
    }
    const newOffset = offset + size;
    return newOffset >= MAX_INT_32
      ? this.db.subarray(offset, newOffset).toString('utf8')
      : this.db.toString('utf8', offset, newOffset);
  }

  private decodeBigUint(offset: number, size: number): bigint {
    if (size > 16) {
      throw new Error(`Invalid size for big unsigned integer: ${size}`);
    }

    const db = this.db;
    let integer = 0n;
    for (let i = 0; i < size; i++) {
      integer <<= 8n;
      integer |= BigInt(db[offset + i]);
    }
    return integer;
  }
}
