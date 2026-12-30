type NodeReader = (offset: number) => number;

export interface Walker {
  left: NodeReader;
  right: NodeReader;
}

const assertInBounds = (db: Buffer, end: number) => {
  if (end > db.length) {
    throw new RangeError('Search tree record is out of bounds');
  }
};

// Faster than `db.readUIntBE()` and `db.readUInt32BE()`, which check all of their
// arguments on every call
const readUint24 = (db: Buffer, offset: number): number => {
  assertInBounds(db, offset + 3);
  return (db[offset] << 16) | (db[offset + 1] << 8) | db[offset + 2];
};

const readUint32 = (db: Buffer, offset: number): number => {
  assertInBounds(db, offset + 4);
  return (
    ((db[offset] << 24) |
      (db[offset + 1] << 16) |
      (db[offset + 2] << 8) |
      db[offset + 3]) >>>
    0
  );
};

const readNodeRight24 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    readUint24(db, offset + 3);

const readNodeLeft24 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    readUint24(db, offset);

const readNodeLeft28 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    ((db[offset + 3] & 0xf0) << 20) | readUint24(db, offset);

const readNodeRight28 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    ((db[offset + 3] & 0x0f) << 24) | readUint24(db, offset + 4);

const readNodeLeft32 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    readUint32(db, offset);

const readNodeRight32 =
  (db: Buffer): NodeReader =>
  (offset: number): number =>
    readUint32(db, offset + 4);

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
