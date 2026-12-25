import Decoder from './decoder';
import ipUtil from './ip';
import { Metadata, parseMetadata } from './metadata';
import { Response } from './reader/response';
import walker, { Walker } from './reader/walker';
import { ReaderOptions } from './types';

const DATA_SECTION_SEPARATOR_SIZE = 16;

export class Reader<T extends Response> {
  public metadata: Metadata;
  private decoder: Decoder;
  private db: Buffer;
  private ipv4StartNodeNumber: number;
  private walker: Walker;
  private opts: ReaderOptions;
  private recordSize: number;
  private nodeCount: number;
  private nodeByteSize: number;
  private dataSectionOffset: number;
  private lastPrefixLength = 0;
  private ipv6Buf = new Uint8Array(16);

  constructor(db: Buffer, opts: ReaderOptions = {}) {
    this.opts = opts;
    this.load(db);
  }

  public load(db: Buffer) {
    if (!Buffer.isBuffer(db)) {
      throw new Error(
        `mmdb-lib expects an instance of Buffer, got: ${typeof db}`
      );
    }
    this.db = db;
    this.metadata = parseMetadata(this.db);
    this.recordSize = this.metadata.recordSize;
    this.nodeCount = this.metadata.nodeCount;
    this.nodeByteSize = this.metadata.nodeByteSize;
    this.dataSectionOffset =
      this.metadata.searchTreeSize - this.metadata.nodeCount;
    this.decoder = new Decoder(
      this.db,
      this.metadata.searchTreeSize + DATA_SECTION_SEPARATOR_SIZE,
      this.opts.cache
    );
    this.walker = walker(this.db, this.recordSize);
    this.ipv4StartNodeNumber = this.ipv4Start();
  }

  public get(ipAddress: string): T | null {
    const pointer = this.findPointer(ipAddress);
    return pointer ? this.resolveDataPointer(pointer) : null;
  }

  public getWithPrefixLength(ipAddress: string): [T | null, number] {
    const pointer = this.findPointer(ipAddress);
    const data = pointer ? this.resolveDataPointer(pointer) : null;
    return [data, this.lastPrefixLength];
  }

  private findAddressInTree(ipAddress: string): [number | null, number] {
    const pointer = this.findPointer(ipAddress);
    return [pointer, this.lastPrefixLength];
  }

  private findPointer(ipAddress: string): number | null {
    const db = this.db;
    const nodeCount = this.nodeCount;
    const recordSize = this.recordSize;
    let nodeNumber = 0;
    let depth = 0;

    if (ipAddress.indexOf(':') === -1) {
      let ip32 = ipUtil.parseIPv4Int(ipAddress);
      // When storing IPv4 addresses in an IPv6 tree, they are stored as-is, so they
      // occupy the first 32-bits of the address space (from 0 to 2**32 - 1).
      // Which means they're padded with zeros.
      nodeNumber = this.ipv4StartNodeNumber;

      if (recordSize === 24) {
        for (; depth < 32 && nodeNumber < nodeCount; depth++) {
          let offset = nodeNumber * 6;
          if (ip32 < 0) offset += 3;
          ip32 <<= 1;
          nodeNumber =
            (db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2];
        }
      } else if (recordSize === 28) {
        for (; depth < 32 && nodeNumber < nodeCount; depth++) {
          const offset = nodeNumber * 7;
          if (ip32 < 0) {
            nodeNumber =
              ((db[offset + 3] & 0x0f) << 24) |
              (db[offset + 4] << 16) |
              (db[offset + 5] << 8) |
              db[offset + 6];
          } else {
            nodeNumber =
              ((db[offset + 3] & 0xf0) << 20) |
              (db[offset] << 16) |
              (db[offset + 1] << 8) |
              db[offset + 2];
          }
          ip32 <<= 1;
        }
      } else {
        for (; depth < 32 && nodeNumber < nodeCount; depth++) {
          let offset = nodeNumber * 8;
          if (ip32 < 0) offset += 4;
          ip32 <<= 1;
          nodeNumber =
            ((db[offset] << 24) |
              (db[offset + 1] << 16) |
              (db[offset + 2] << 8) |
              db[offset + 3]) >>>
            0;
        }
      }
    } else {
      const buf = this.ipv6Buf;
      ipUtil.parseIPv6Into(ipAddress, buf);

      if (recordSize === 24) {
        for (; depth < 128 && nodeNumber < nodeCount; depth++) {
          let offset = nodeNumber * 6;
          if ((buf[depth >> 3] >>> (7 ^ (depth & 7))) & 1) offset += 3;
          nodeNumber =
            (db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2];
        }
      } else if (recordSize === 28) {
        for (; depth < 128 && nodeNumber < nodeCount; depth++) {
          const offset = nodeNumber * 7;
          if ((buf[depth >> 3] >>> (7 ^ (depth & 7))) & 1) {
            nodeNumber =
              ((db[offset + 3] & 0x0f) << 24) |
              (db[offset + 4] << 16) |
              (db[offset + 5] << 8) |
              db[offset + 6];
          } else {
            nodeNumber =
              ((db[offset + 3] & 0xf0) << 20) |
              (db[offset] << 16) |
              (db[offset + 1] << 8) |
              db[offset + 2];
          }
        }
      } else {
        for (; depth < 128 && nodeNumber < nodeCount; depth++) {
          let offset = nodeNumber * 8;
          if ((buf[depth >> 3] >>> (7 ^ (depth & 7))) & 1) offset += 4;
          nodeNumber =
            ((db[offset] << 24) |
              (db[offset + 1] << 16) |
              (db[offset + 2] << 8) |
              db[offset + 3]) >>>
            0;
        }
      }
    }

    this.lastPrefixLength = depth;
    return nodeNumber > nodeCount ? nodeNumber : null;
  }

  private resolveDataPointer(pointer: number): any {
    // In order to determine where in the file this offset really points to, we also
    // need to know where the data section starts. This can be calculated by
    // determining the size of the search tree in bytes and then adding an additional
    // 16 bytes for the data section separator.
    // So the final formula to determine the offset in the file is:
    //     $offset_in_file = ( $record_value - $node_count )
    //                       + $search_tree_size_in_bytes
    const resolved = pointer + this.dataSectionOffset;
    return this.decoder.decodeFastValue(resolved);
  }

  private ipv4Start(): number {
    if (this.metadata.ipVersion === 4) {
      return 0;
    }

    const nodeCount = this.nodeCount;
    const nodeByteSize = this.nodeByteSize;

    let pointer = 0;
    let i = 0;

    for (; i < 96 && pointer < nodeCount; i++) {
      const offset = pointer * nodeByteSize;
      pointer = this.walker.left(offset);
    }
    return pointer;
  }
}

export * from './reader/response';
