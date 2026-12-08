/**
 * What a file really is, from its first bytes (its signature); the extension only picks within a
 * family and must agree. Used by report attachments and calendar announcement images.
 */
export function sniffFile(buffer: Buffer, filename: string):
  | { extension: string; contentType: string }
  | null {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (buffer.subarray(0, 5).toString() === '%PDF-' && ext === 'pdf') {
    return { extension: 'pdf', contentType: 'application/pdf' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
    && (ext === 'jpg' || ext === 'jpeg')) {
    return { extension: ext === 'jpeg' ? 'jpeg' : 'jpg', contentType: 'image/jpeg' };
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && ext === 'png') {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (buffer.subarray(0, 6).toString() === 'GIF87a' || buffer.subarray(0, 6).toString() === 'GIF89a') {
    if (ext === 'gif') return { extension: 'gif', contentType: 'image/gif' };
  }
  if (buffer.subarray(0, 4).toString() === 'RIFF'
    && buffer.subarray(8, 12).toString() === 'WEBP'
    && ext === 'webp') {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  if (buffer.subarray(4, 8).toString() === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString();
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand) && ext === 'heic') {
      return { extension: 'heic', contentType: 'image/heic' };
    }
  }
  if (buffer.subarray(0, 8).equals(Buffer.from('D0CF11E0A1B11AE1', 'hex'))) {
    const legacy: Record<string, string> = {
      doc: 'application/msword',
      xls: 'application/vnd.ms-excel',
      ppt: 'application/vnd.ms-powerpoint',
    };
    if (legacy[ext]) return { extension: ext, contentType: legacy[ext]! };
  }
  if (buffer.subarray(0, 2).toString() === 'PK') {
    const text = buffer.toString('latin1');
    if (text.includes('word/') && ext === 'docx') {
      return { extension: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    }
    if (text.includes('xl/') && ext === 'xlsx') {
      return { extension: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    }
    if (text.includes('ppt/') && ext === 'pptx') {
      return { extension: 'pptx', contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    }
  }
  if (ext === 'csv' && looksLikeText(buffer)) {
    return { extension: 'csv', contentType: 'text/csv' };
  }
  if (ext === 'txt' && looksLikeText(buffer)) {
    return { extension: 'txt', contentType: 'text/plain' };
  }
  return null;
}

export function looksLikeText(buffer: Buffer): boolean {
  if (!buffer.length) return false;
  const sample = buffer.subarray(0, 8192);
  let control = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127) control++;
  }
  return control / sample.length <= 0.02;
}

/** A file name safe inside a Content-Disposition header. */
export function safeFilename(filename: string): string {
  return filename.replace(/[\r\n"]/g, '_').slice(0, 180);
}
