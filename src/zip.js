const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc >>> 0;
});

export function crc32(data) {
  let value = 0xffffffff;
  for (const byte of data) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

/** Classic ZIP with stored entries, UTF-8 names and no external dependencies. */
export function zipFiles(files) {
  if (!Array.isArray(files) || files.length > 65535) throw new Error('ZIP에 넣을 파일 목록이 올바르지 않습니다.');
  const names = new Set(), encoder = new TextEncoder();
  let total = 22;
  const entries = files.map(file => {
    if (!file || typeof file.name !== 'string' || !file.name || /^[\\/]|^[a-z]:/i.test(file.name)
      || file.name.includes('\\') || file.name.includes('\0') || file.name.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('ZIP 파일 이름은 안전한 상대 경로여야 합니다.');
    if (!(file.data instanceof Uint8Array)) throw new Error('ZIP 파일 데이터는 Uint8Array여야 합니다.');
    if (names.has(file.name)) throw new Error('ZIP 파일 이름이 중복되었습니다.');
    names.add(file.name);
    const name = encoder.encode(file.name);
    if (name.length > 65535 || file.data.length > 0xffffffff) throw new Error('ZIP 파일 크기 제한을 넘었습니다.');
    total += 30 + name.length + file.data.length + 46 + name.length;
    return { name, data: file.data, crc: crc32(file.data) };
  });
  if (total > 256 * 1024 * 1024) throw new Error('ZIP은 한 번에 256MB까지 만들 수 있습니다. 내보낼 이미지를 나누어 주세요.');
  const output = new Uint8Array(total), view = new DataView(output.buffer);
  const date = new Date(), year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const u16 = (offset, value) => view.setUint16(offset, value, true);
  const u32 = (offset, value) => view.setUint32(offset, value, true);
  let offset = 0;
  for (const entry of entries) {
    entry.offset = offset;
    u32(offset, 0x04034b50); u16(offset + 4, 20); u16(offset + 6, 0x0800);
    u16(offset + 8, 0); u16(offset + 10, dosTime); u16(offset + 12, dosDate);
    u32(offset + 14, entry.crc); u32(offset + 18, entry.data.length); u32(offset + 22, entry.data.length);
    u16(offset + 26, entry.name.length); u16(offset + 28, 0);
    output.set(entry.name, offset + 30); output.set(entry.data, offset + 30 + entry.name.length);
    offset += 30 + entry.name.length + entry.data.length;
  }
  const centralOffset = offset;
  for (const entry of entries) {
    u32(offset, 0x02014b50); u16(offset + 4, 20); u16(offset + 6, 20); u16(offset + 8, 0x0800);
    u16(offset + 10, 0); u16(offset + 12, dosTime); u16(offset + 14, dosDate);
    u32(offset + 16, entry.crc); u32(offset + 20, entry.data.length); u32(offset + 24, entry.data.length);
    u16(offset + 28, entry.name.length); u16(offset + 30, 0); u16(offset + 32, 0);
    u16(offset + 34, 0); u16(offset + 36, 0); u32(offset + 38, 0); u32(offset + 42, entry.offset);
    output.set(entry.name, offset + 46); offset += 46 + entry.name.length;
  }
  const centralSize = offset - centralOffset;
  u32(offset, 0x06054b50); u16(offset + 4, 0); u16(offset + 6, 0);
  u16(offset + 8, entries.length); u16(offset + 10, entries.length);
  u32(offset + 12, centralSize); u32(offset + 16, centralOffset); u16(offset + 20, 0);
  return output;
}
