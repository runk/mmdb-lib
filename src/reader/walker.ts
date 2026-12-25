type NodeReader = (offset: number) => number;

export interface Walker {
  left: NodeReader;
  right: NodeReader;
}

const readNodeRight24 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    (db[offset + 3] << 16) | (db[offset + 4] << 8) | db[offset + 5];

const readNodeLeft24 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    (db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2];

const readNodeLeft28 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    ((db[offset + 3] & 0xf0) << 20) |
    (db[offset] << 16) |
    (db[offset + 1] << 8) |
    db[offset + 2];

const readNodeRight28 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    ((db[offset + 3] & 0x0f) << 24) |
    (db[offset + 4] << 16) |
    (db[offset + 5] << 8) |
    db[offset + 6];

const readNodeLeft32 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    ((db[offset] << 24) |
      (db[offset + 1] << 16) |
      (db[offset + 2] << 8) |
      db[offset + 3]) >>>
    0;

const readNodeRight32 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    ((db[offset + 4] << 24) |
      (db[offset + 5] << 16) |
      (db[offset + 6] << 8) |
      db[offset + 7]) >>>
    0;

export default (db: Buffer, recordSize: number): Walker => {
  switch (recordSize) {
    case 24:
      return { left: readNodeLeft24(db), right: readNodeRight24(db) };
    case 28:
      return { left: readNodeLeft28(db), right: readNodeRight28(db) };
    case 32:
      return { left: readNodeLeft32(db), right: readNodeRight32(db) };
  }
  throw new Error('Unsupported record size');
};
