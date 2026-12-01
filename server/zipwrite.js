"use strict";
/* A small .zip writer: stored entries only (what goes in is already compressed), UTF-8 names (general purpose bit 11), no zip64, no dependency on purpose.
   zipStored([{name, data}], date) -> Buffer; the whole archive is built in memory. Throws {code:"too_large"} where zip64 would be needed. */
const MAX_ENTRIES = 0xffff, MAX_BYTES = 0xffffffff;   // both values themselves mean "see the zip64 record", so an archive stays strictly below them
const LOCAL = 30, CENTRAL = 46, END = 22, UTF8 = 0x0800;

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/* MS-DOS date and time, taken from the UTC fields of `d`: the caller shifts it to the zone it wants shown */
const dosTime = d => (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
const dosDate = d => (Math.max(0, d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();

function zipStored(entries, date = new Date()) {
  const tooLarge = () => Object.assign(new Error("too_large"), { code: "too_large" });
  if (entries.length >= MAX_ENTRIES) throw tooLarge();
  const names = entries.map(e => Buffer.from(e.name, "utf8"));
  const total = entries.reduce((n, e, i) => n + LOCAL + CENTRAL + 2 * names[i].length + e.data.length, END);
  if (total >= MAX_BYTES) throw tooLarge();

  const time = dosTime(date), day = dosDate(date), body = [], dir = [];
  let off = 0;
  entries.forEach((e, i) => {
    const name = names[i], crc = crc32(e.data), size = e.data.length;
    const h = Buffer.alloc(LOCAL);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(UTF8, 6); h.writeUInt16LE(time, 10); h.writeUInt16LE(day, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(size, 18); h.writeUInt32LE(size, 22); h.writeUInt16LE(name.length, 26);
    body.push(h, name, e.data);
    const c = Buffer.alloc(CENTRAL);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(UTF8, 8); c.writeUInt16LE(time, 12); c.writeUInt16LE(day, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(size, 20); c.writeUInt32LE(size, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    dir.push(c, name);
    off += LOCAL + name.length + size;
  });
  const cd = Buffer.concat(dir), end = Buffer.alloc(END);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...body, cd, end]);
}

module.exports = { zipStored, crc32 };
