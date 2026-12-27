/**
 * The open objects of a JSON document that is read as a stream, and their member names (`runner-fact-scan.ts`).
 *
 * WHY NOT A `Set` AN OBJECT. A public file may hold millions of small objects, and a set and a string for each of them
 * is garbage faster than an isolate collects it: a 128 MiB file grew the process by 115 MB. Here every name is bytes in
 * one buffer, every object is a place in a few typed arrays, and closing an object only moves their ends back. They
 * grow by doubling and are kept for the next object, so a file allocates by the most it ever has open, not by what it
 * holds in all.
 *
 * A NAME IS ITS BYTES. Two names are the same when `JSON.parse` would give the same string: an escaped name is decoded
 * as it is added, two `\u` halves of a pair become the one character they are, and half a pair alone keeps the three
 * bytes its number has, which no UTF-8 text holds.
 *
 * THE LOOKUP. One hash table with linear probing holds the names of every open object. Names leave it in the reverse
 * of the order they came in, so a slot can simply be emptied: nothing that is left was placed past it. The hash is
 * keyed at random, so that whoever writes a file cannot tell which names fall on one slot. The key alone does not do
 * that: with nothing but the product by it for each byte, two blocks of 128 bytes had the same hash under every key
 * (their difference is a polynomial in the key that a high power of two always divides), and names made of such blocks
 * took a lookup through all of them. The shift after each product breaks that form. It is no proof against every choice
 * of names, as a cryptographic hash would be: only the comparison of the bytes decides a verdict, never the hash, so
 * names that do collide cost time and nothing else.
 * It takes the object's depth in, or one name in each of many nested objects would do the same; and since every step of
 * it is one to one, equal bytes with equal hashes are names of one object.
 */

/** Names up to this many bytes are copied byte by byte: a view for each of millions of them would be garbage too. */
const COPY_BY_BYTE_MAX = 64;

/** What a byte after a backslash stands for, where it is not itself. */
const ESCAPED: Readonly<Record<number, number>> = {
  98: 0x08,
  102: 0x0c,
  110: 0x0a,
  114: 0x0d,
  116: 0x09,
};

const isHigh = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;
const hexValue = (c: number): number => (c <= 0x39 ? c - 0x30 : (c | 0x20) - 0x57);

const doubled = (from: Int32Array): Int32Array<ArrayBuffer> => {
  const larger = new Int32Array(from.length * 2);
  larger.set(from);
  return larger;
};

const randomWord = (): number => (Math.random() * 0x100000000) | 0;

export class OpenNames {
  /** The names' bytes, one after another; then those of the name being read, as the file has them. */
  private bytes = new Uint8Array(1024);
  private used = 0;
  private reading = 0;

  /** How many names are held; for each, in the order they came, where its bytes start, its hash and its slot. */
  private count = 0;
  private starts = new Int32Array(64);
  private hashes = new Int32Array(64);
  private slots = new Int32Array(64);
  /** The hash table: a name's number and one, or 0 for an empty slot. Its length is a power of two. */
  private table = new Int32Array(256);

  /** How many objects are open; for each, its first name's number and that of the member being read. */
  private depth = 0;
  private firsts = new Int32Array(16);
  private members = new Int32Array(16);

  private readonly seed = randomWord();
  private readonly factor = randomWord() | 1;

  /** The length of the last name added, as a JavaScript string has it. */
  length = 0;

  open(): void {
    if (this.depth === this.firsts.length) {
      this.firsts = doubled(this.firsts);
      this.members = doubled(this.members);
    }
    this.firsts[this.depth++] = this.count;
  }

  /** Close the innermost object and forget its names. */
  close(): void {
    const first = this.firsts[--this.depth] as number;
    if (this.count === first) return;
    while (this.count > first) this.table[this.slots[--this.count] as number] = 0;
    this.used = this.starts[first] as number;
  }

  /** The bytes read so far of the name being read. */
  get readingLength(): number {
    return this.reading;
  }

  startName(): void {
    this.reading = 0;
  }

  /** Read on in the name: `from[start, end)`, as the file has it. */
  read(from: Uint8Array, start: number, end: number): void {
    const at = this.used + this.reading;
    const length = at + (end - start);
    if (length > this.bytes.length) {
      const larger = new Uint8Array(Math.max(length, this.bytes.length * 2));
      larger.set(this.bytes.subarray(0, at));
      this.bytes = larger;
    }
    if (end - start > COPY_BY_BYTE_MAX) this.bytes.set(from.subarray(start, end), at);
    else for (let i = start; i < end; i++) this.bytes[at + i - start] = from[i] as number;
    this.reading += end - start;
  }

  /**
   * The name that was read is the innermost object's next member; false when that object has the name already. `escaped`
   * says that it holds a backslash. Its bytes must be UTF-8, and its escapes well formed.
   */
  add(escaped: boolean): boolean {
    const start = this.used;
    const end = escaped ? this.unescape() : start + this.reading;
    const { bytes, factor } = this;
    let hash = this.seed ^ Math.imul(this.depth, 0x9e3779b1);
    let length = 0;
    for (let i = start; i < end; i++) {
      const c = bytes[i] as number;
      hash = Math.imul(hash ^ c, factor);
      hash ^= hash >>> 15;
      // One for each character, two past U+FFFF: every byte but those that continue one.
      if ((c & 0xc0) !== 0x80) length += c >= 0xf0 ? 2 : 1;
    }
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    hash ^= hash >>> 13;
    this.length = length;
    this.reading = 0;

    if (this.count * 2 >= this.table.length) this.widen();
    const mask = this.table.length - 1;
    let slot = hash & mask;
    for (; ; slot = (slot + 1) & mask) {
      const held = (this.table[slot] as number) - 1;
      if (held < 0) break;
      if (this.hashes[held] === hash && this.sameAs(held, start, end)) {
        this.members[this.depth - 1] = held;
        return false;
      }
    }
    if (this.count + 1 >= this.starts.length) {
      this.starts = doubled(this.starts);
      this.hashes = doubled(this.hashes);
      this.slots = doubled(this.slots);
    }
    const name = this.count++;
    this.starts[name] = start;
    this.starts[name + 1] = end;
    this.hashes[name] = hash;
    this.slots[name] = slot;
    this.table[slot] = name + 1;
    this.used = end;
    this.members[this.depth - 1] = name;
    return true;
  }

  /** Whether the member being read, `outward` objects out from the innermost, has this name. */
  memberIs(outward: number, name: Uint8Array): boolean {
    const held = this.members[this.depth - 1 - outward] as number;
    const start = this.starts[held] as number;
    if ((this.starts[held + 1] as number) - start !== name.length) return false;
    for (let i = 0; i < name.length; i++) if (this.bytes[start + i] !== name[i]) return false;
    return true;
  }

  /** The length in bytes of the innermost object's member being read. */
  get memberBytes(): number {
    const held = this.members[this.depth - 1] as number;
    return (this.starts[held + 1] as number) - (this.starts[held] as number);
  }

  private sameAs(held: number, start: number, end: number): boolean {
    const from = this.starts[held] as number;
    if ((this.starts[held + 1] as number) - from !== end - start) return false;
    for (let i = start; i < end; i++) {
      if (this.bytes[from + i - start] !== this.bytes[i]) return false;
    }
    return true;
  }

  /** Double the table, and place the names again in the order they came. */
  private widen(): void {
    this.table = new Int32Array(this.table.length * 2);
    const mask = this.table.length - 1;
    for (let name = 0; name < this.count; name++) {
      let slot = (this.hashes[name] as number) & mask;
      while (this.table[slot] !== 0) slot = (slot + 1) & mask;
      this.table[slot] = name + 1;
      this.slots[name] = slot;
    }
  }

  /** Decode the escapes of the name that was read, where it is: no escape is shorter than what it stands for. */
  private unescape(): number {
    const { bytes } = this;
    const end = this.used + this.reading;
    let to = this.used;
    /** The half of a pair written last, or 0. */
    let high = 0;
    for (let at = this.used; at < end; ) {
      const c = bytes[at++] as number;
      if (c !== 0x5c) {
        bytes[to++] = c;
        high = 0;
        continue;
      }
      const kind = bytes[at++] as number;
      if (kind !== 0x75) {
        bytes[to++] = ESCAPED[kind] ?? kind;
        high = 0;
        continue;
      }
      let unit = 0;
      for (let digit = 0; digit < 4; digit++) unit = unit * 16 + hexValue(bytes[at++] as number);
      if (high > 0 && isLow(unit)) {
        const point = 0x10000 + (high - 0xd800) * 0x400 + (unit - 0xdc00);
        to -= 3;
        bytes[to++] = 0xf0 | (point >> 18);
        bytes[to++] = 0x80 | ((point >> 12) & 0x3f);
        bytes[to++] = 0x80 | ((point >> 6) & 0x3f);
        bytes[to++] = 0x80 | (point & 0x3f);
        high = 0;
        continue;
      }
      if (unit < 0x80) bytes[to++] = unit;
      else if (unit < 0x800) {
        bytes[to++] = 0xc0 | (unit >> 6);
        bytes[to++] = 0x80 | (unit & 0x3f);
      } else {
        bytes[to++] = 0xe0 | (unit >> 12);
        bytes[to++] = 0x80 | ((unit >> 6) & 0x3f);
        bytes[to++] = 0x80 | (unit & 0x3f);
      }
      high = isHigh(unit) ? unit : 0;
    }
    return to;
  }
}
