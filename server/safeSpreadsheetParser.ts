import zlib from 'node:zlib';
import { RoleServiceHttpError } from './roleService.ts';

export const MAX_ZIP_ENTRIES = 250;
export const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 16 * 1024 * 1024; // 16 MB per archive member
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 32 * 1024 * 1024; // 32 MB total across archive
export const MAX_ZIP_COMPRESSION_RATIO = 100;
export const MAX_SPREADSHEET_ROWS = 5000;
export const MAX_SPREADSHEET_COLS = 50;
export const MAX_SPREADSHEET_CELL_CHARS = 10_000;
export const MAX_SHARED_STRINGS = 100_000;
export const MAX_SHEET_CELLS = 250_000;

const EOCD_SIGNATURE = 0x06054b50;
const CEN_SIGNATURE = 0x02014b50;
const LOC_SIGNATURE = 0x04034b50;
const ZIP64_SENTINEL = 0xffffffff;

const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const ACTIVE_MACRO_ENTRY_PATTERN =
  /(?:^|\/)(?:vbaProject\.bin|vbaData\.xml)$|^(?:xl|word)\/(?:macrosheets|activeX)\//i;

const DANGEROUS_FORMULA_COMMAND_PATTERN =
  /(?:^|[\s\x00-\x1f=+\-@])(?:cmd|powershell|mshta|wscript|cscript|rundll32|regsvr32|bash|sh)\s*[|!]/i;

const DANGEROUS_EXCEL_FUNC_PATTERN =
  /^[\s\x00-\x1f]*=\s*(?:cmd|hyperlink|webservice|importxml|importdata|importhtml|importrange|exec|system|shell|register\.id|call|dde)\s*(?:\(|[|!])/i;

const CONTROL_PRECEDED_FORMULA_PATTERN = /^[\x00-\x1f]+[=+\-@]/;

export interface ZipCentralDirEntry {
  fileName: string;
  normalizedName: string;
  gpFlags: number;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ParsedSpreadsheetData {
  rows: Record<string, unknown>[];
  matrix: string[][];
}

function isUnsafeZipPath(entryName: string): boolean {
  if (!entryName || entryName.includes('\0')) return true;
  if (entryName.startsWith('/') || entryName.startsWith('\\')) return true;
  if (/^[a-zA-Z]:/.test(entryName)) return true;
  const parts = entryName.replace(/\\/g, '/').split('/');
  return parts.some(part => part === '..');
}

function findEocdOffset(buffer: Buffer): number {
  const minOffset = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= buffer.length) {
        return i;
      }
    }
  }
  return -1;
}

/**
 * Inspects a PKZIP Central Directory without decompressing anything yet, failing closed
 * on malformed headers, encrypted entries, path traversal, active macros, or declared bomb ratios.
 */
export function indexZipCentralDirectory(
  buffer: Buffer,
  options?: {
    maxEntries?: number;
    maxEntryBytes?: number;
    maxTotalBytes?: number;
    maxCompressionRatio?: number;
    rejectMacros?: boolean;
  }
): Map<string, ZipCentralDirEntry> {
  const maxEntries = options?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxEntryBytes = options?.maxEntryBytes ?? MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES;
  const maxRatio = options?.maxCompressionRatio ?? MAX_ZIP_COMPRESSION_RATIO;
  const rejectMacros = options?.rejectMacros ?? true;

  if (!buffer || buffer.length < 22 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw new RoleServiceHttpError(422, 'Invalid or corrupted OOXML archive signature.');
  }

  const eocdOffset = findEocdOffset(buffer);
  if (eocdOffset < 0) {
    throw new RoleServiceHttpError(422, 'Malformed OOXML archive: missing ZIP directory trailer.');
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new RoleServiceHttpError(422, 'Multi-disk ZIP archives are not supported.');
  }
  if (totalEntries === 0 || totalEntries > maxEntries) {
    throw new RoleServiceHttpError(
      422,
      `Archive entry count (${totalEntries}) is invalid or exceeds the safe limit of ${maxEntries}.`
    );
  }
  if (cdOffset === ZIP64_SENTINEL || cdSize === ZIP64_SENTINEL || cdOffset + cdSize > eocdOffset) {
    throw new RoleServiceHttpError(422, 'Malformed ZIP central directory boundaries.');
  }

  const entries = new Map<string, ZipCentralDirEntry>();
  let cursor = cdOffset;
  let declaredTotalUncompressed = 0;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new RoleServiceHttpError(422, 'Truncated ZIP central directory record.');
    }
    const sig = buffer.readUInt32LE(cursor);
    if (sig !== CEN_SIGNATURE) {
      throw new RoleServiceHttpError(422, 'Corrupted ZIP central directory entry.');
    }

    const gpFlags = buffer.readUInt16LE(cursor + 8);
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const recordEnd = cursor + 46 + fileNameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      throw new RoleServiceHttpError(422, 'Truncated ZIP entry metadata.');
    }

    if ((gpFlags & 0x01) !== 0) {
      throw new RoleServiceHttpError(422, 'Encrypted archives are not supported.');
    }
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new RoleServiceHttpError(422, 'Unsupported ZIP compression method in archive.');
    }
    if (
      compressedSize === ZIP64_SENTINEL ||
      uncompressedSize === ZIP64_SENTINEL ||
      localHeaderOffset >= cdOffset
    ) {
      throw new RoleServiceHttpError(422, 'Unsupported or out-of-bounds ZIP entry offset.');
    }

    const fileName = buffer.toString('utf8', cursor + 46, cursor + 46 + fileNameLen);
    if (isUnsafeZipPath(fileName)) {
      throw new RoleServiceHttpError(422, 'Archive contains unsafe entry path traversal.');
    }

    const normalizedName = fileName.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    if (rejectMacros && ACTIVE_MACRO_ENTRY_PATTERN.test(normalizedName)) {
      throw new RoleServiceHttpError(422, 'Macro-enabled spreadsheets or embedded VBA binaries are not permitted.');
    }

    if (uncompressedSize > maxEntryBytes) {
      throw new RoleServiceHttpError(422, 'Archive member exceeds maximum allowed uncompressed size.');
    }
    if (uncompressedSize > 64 * 1024) {
      if (compressedSize === 0 || uncompressedSize / compressedSize > maxRatio) {
        throw new RoleServiceHttpError(
          422,
          'Archive compression ratio exceeds safe limits and was rejected as a potential decompression bomb.'
        );
      }
    }

    declaredTotalUncompressed += uncompressedSize;
    if (declaredTotalUncompressed > maxTotalBytes) {
      throw new RoleServiceHttpError(
        422,
        'Total uncompressed archive size exceeds the safe 32 MB limit.'
      );
    }

    if (!normalizedName.endsWith('/')) {
      if (entries.has(normalizedName)) {
        throw new RoleServiceHttpError(
          422,
          'Archive contains duplicate entry names and was rejected for security.'
        );
      }
      entries.set(normalizedName, {
        fileName,
        normalizedName,
        gpFlags,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset
      });
    }

    cursor = recordEnd;
  }

  return entries;
}

/**
 * Inflates a single indexed ZIP member with hard C++-level `maxOutputLength` enforcement
 * so forged ZIP headers cannot trigger unbounded memory growth.
 */
export function extractZipEntryBuffer(
  archiveBuffer: Buffer,
  entry: ZipCentralDirEntry,
  budget: { remainingTotalBytes: number; maxEntryBytes?: number }
): Buffer {
  const maxEntryBytes = Math.min(
    budget.maxEntryBytes ?? MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES,
    budget.remainingTotalBytes
  );
  if (maxEntryBytes <= 0) {
    throw new RoleServiceHttpError(
      422,
      'Total uncompressed archive size exceeds the safe 32 MB limit.'
    );
  }

  const loc = entry.localHeaderOffset;
  if (loc + 30 > archiveBuffer.length || archiveBuffer.readUInt32LE(loc) !== LOC_SIGNATURE) {
    throw new RoleServiceHttpError(422, 'Corrupted ZIP local file header.');
  }

  const locNameLen = archiveBuffer.readUInt16LE(loc + 26);
  const locExtraLen = archiveBuffer.readUInt16LE(loc + 28);
  const dataStart = loc + 30 + locNameLen + locExtraLen;
  const dataEnd = dataStart + entry.compressedSize;

  if (dataEnd > archiveBuffer.length || dataStart > archiveBuffer.length) {
    throw new RoleServiceHttpError(422, 'Truncated compressed data inside archive.');
  }

  const compressedSlice = archiveBuffer.subarray(dataStart, dataEnd);
  let inflated: Buffer;

  if (entry.compressionMethod === 0) {
    if (compressedSlice.length > maxEntryBytes) {
      throw new RoleServiceHttpError(422, 'Archive member exceeds safe uncompressed size limit.');
    }
    inflated = Buffer.from(compressedSlice);
  } else {
    try {
      inflated = zlib.inflateRawSync(compressedSlice, { maxOutputLength: maxEntryBytes });
    } catch (err) {
      const code = (err as { code?: unknown })?.code;
      const msg = err instanceof Error ? err.message : '';
      if (code === 'ERR_BUFFER_TOO_SMALL' || /output length|buffer/i.test(msg)) {
        throw new RoleServiceHttpError(
          422,
          'Decompression exceeded safe memory limits and was rejected.'
        );
      }
      throw new RoleServiceHttpError(422, 'Corrupted compressed data in archive.');
    }
  }

  budget.remainingTotalBytes -= inflated.length;
  if (budget.remainingTotalBytes < 0) {
    throw new RoleServiceHttpError(422, 'Total uncompressed archive size exceeds the safe 32 MB limit.');
  }
  return inflated;
}

/**
 * Validates all ZIP entries in a DOCX archive before handing off to mammoth, preventing
 * zip bombs, forged uncompressed sizes, macro attachments, and path-traversal entries.
 */
export function verifySafeDocxZipArchive(buffer: Buffer): void {
  const entries = indexZipCentralDirectory(buffer, { rejectMacros: true });
  const hasDocumentXml = entries.has('word/document.xml');
  if (!hasDocumentXml) {
    throw new RoleServiceHttpError(
      422,
      'Could not parse DOCX document. Please check that the file is a valid Word (.docx) document. / यह DOCX फ़ाइल पढ़ी नहीं जा सकी।'
    );
  }

  const budget = { remainingTotalBytes: MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES };
  for (const entry of entries.values()) {
    if (entry.normalizedName.endsWith('/')) continue;
    const inflated = extractZipEntryBuffer(buffer, entry, budget);
    if (entry.normalizedName.endsWith('.xml') || entry.normalizedName.endsWith('.rels')) {
      const xmlText = inflated.toString('utf8');
      if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
        throw new RoleServiceHttpError(422, 'XML entity declarations (DTD/XXE) are not allowed.');
      }
    }
  }
}

export function sanitizeAndValidateCellText(rawValue: unknown): string {
  const str = String(rawValue ?? '').slice(0, MAX_SPREADSHEET_CELL_CHARS);
  if (!str) return '';

  if (DANGEROUS_FORMULA_COMMAND_PATTERN.test(str) || DANGEROUS_EXCEL_FUNC_PATTERN.test(str)) {
    throw new RoleServiceHttpError(
      422,
      'Uploaded spreadsheet contains disallowed executable formula or command syntax. Remove formulas starting with =CMD, =HYPERLINK, =WEBSERVICE, or external execution functions and re-upload.'
    );
  }

  if (CONTROL_PRECEDED_FORMULA_PATTERN.test(str)) {
    throw new RoleServiceHttpError(
      422,
      'Uploaded spreadsheet contains disallowed control-prefixed formula payload.'
    );
  }

  // Strip passive leading '=' or '@' formula triggers so stored text can never act as a spreadsheet formula
  if (/^\s*[=@]/.test(str)) {
    return str.replace(/^\s*[=@]+/, '').trim();
  }

  return str.trim();
}

function assertSafeXml(xmlText: string): void {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
    throw new RoleServiceHttpError(422, 'XML entity declarations (DTD/XXE) are not allowed in spreadsheets.');
  }
}

function decodeXmlEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(lt|gt|amp|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (full, entity: string) => {
    switch (entity) {
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'amp':
        return '&';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const codePoint = entity.startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
          return '';
        }
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
    }
  });
}

function parseXmlAttributes(attrText: string): Record<string, string> {
  const attrs = Object.create(null) as Record<string, string>;
  let i = 0;
  const len = attrText.length;
  while (i < len) {
    while (i < len && /\s/.test(attrText[i])) i++;
    if (i >= len || attrText[i] === '/' || attrText[i] === '>') break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrText[i])) i++;
    const name = attrText.slice(nameStart, i);
    while (i < len && /\s/.test(attrText[i])) i++;
    if (attrText[i] !== '=') continue;
    i++;
    while (i < len && /\s/.test(attrText[i])) i++;
    const quote = attrText[i];
    let value = '';
    if (quote === '"' || quote === "'") {
      i++;
      const valStart = i;
      const closeIdx = attrText.indexOf(quote, valStart);
      if (closeIdx === -1) break;
      value = attrText.slice(valStart, closeIdx);
      i = closeIdx + 1;
    } else {
      const valStart = i;
      while (i < len && !/[\s/>]/.test(attrText[i])) i++;
      value = attrText.slice(valStart, i);
    }
    if (name && !DANGEROUS_PROTO_KEYS.has(name)) {
      attrs[name] = decodeXmlEntities(value);
    }
  }
  return attrs;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findNextOpenTag(
  xml: string,
  tagName: string,
  fromIndex: number
): { start: number; tagEnd: number; tagName: string; selfClosing: boolean; attrs: Record<string, string> } | null {
  const tagRegex = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${escapeRegExp(tagName)}(?=[\\s/>])`, 'g');
  tagRegex.lastIndex = Math.max(0, fromIndex);
  const match = tagRegex.exec(xml);
  if (!match) return null;

  const pos = match.index;
  const matchedTagName = match[0].slice(1);
  const gt = xml.indexOf('>', pos + match[0].length);
  if (gt === -1) return null;

  const rawInside = xml.slice(pos + match[0].length, gt);
  const selfClosing = rawInside.trimEnd().endsWith('/');
  return {
    start: pos,
    tagEnd: gt + 1,
    tagName: matchedTagName,
    selfClosing,
    attrs: parseXmlAttributes(rawInside)
  };
}

function findCloseTag(
  xml: string,
  exactTagName: string,
  fromIndex: number
): { start: number; end: number } | null {
  const exactClose = `</${exactTagName}>`;
  const exactPos = xml.indexOf(exactClose, fromIndex);
  if (exactPos !== -1) {
    return { start: exactPos, end: exactPos + exactClose.length };
  }
  const closeRegex = new RegExp(`</${escapeRegExp(exactTagName)}\\s*>`, 'g');
  closeRegex.lastIndex = Math.max(0, fromIndex);
  const match = closeRegex.exec(xml);
  if (!match) return null;
  return { start: match.index, end: match.index + match[0].length };
}

function extractTextTags(xmlSlice: string): string {
  let out = '';
  let cursor = 0;
  while (cursor < xmlSlice.length) {
    // Skip phonetic reading blocks <rPh>...</rPh> (including namespaced variants)
    const rphOpen = findNextOpenTag(xmlSlice, 'rPh', cursor);
    const tOpen = findNextOpenTag(xmlSlice, 't', cursor);
    if (!tOpen) break;

    if (rphOpen && rphOpen.start < tOpen.start) {
      if (rphOpen.selfClosing) {
        cursor = rphOpen.tagEnd;
        continue;
      }
      const rphClose = findCloseTag(xmlSlice, rphOpen.tagName, rphOpen.tagEnd);
      if (rphClose) {
        cursor = rphClose.end;
        continue;
      }
    }

    if (tOpen.selfClosing) {
      cursor = tOpen.tagEnd;
      continue;
    }
    const closeTag = findCloseTag(xmlSlice, tOpen.tagName, tOpen.tagEnd);
    if (!closeTag) break;
    out += decodeXmlEntities(xmlSlice.slice(tOpen.tagEnd, closeTag.start));
    cursor = closeTag.end;
  }
  return out;
}

function resolveFirstWorksheetEntryPath(
  entries: Map<string, ZipCentralDirEntry>,
  archiveBuffer: Buffer,
  budget: { remainingTotalBytes: number }
): string {
  const workbookEntry = entries.get('xl/workbook.xml');
  if (!workbookEntry) {
    throw new RoleServiceHttpError(422, 'Invalid XLSX workbook: missing xl/workbook.xml.');
  }

  const workbookXml = extractZipEntryBuffer(archiveBuffer, workbookEntry, budget).toString('utf8');
  assertSafeXml(workbookXml);

  const firstSheetTag = findNextOpenTag(workbookXml, 'sheet', 0);
  if (!firstSheetTag) {
    throw new RoleServiceHttpError(422, 'Spreadsheet contains no worksheets. / शीट खाली है।');
  }

  const relId =
    firstSheetTag.attrs['r:id'] ||
    firstSheetTag.attrs.id ||
    Object.entries(firstSheetTag.attrs).find(([k]) => k.toLowerCase().endsWith(':id'))?.[1] ||
    '';
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels');

  if (relsEntry && relId) {
    const relsXml = extractZipEntryBuffer(archiveBuffer, relsEntry, budget).toString('utf8');
    assertSafeXml(relsXml);

    let cursor = 0;
    while (cursor < relsXml.length) {
      const relTag = findNextOpenTag(relsXml, 'Relationship', cursor);
      if (!relTag) break;
      cursor = relTag.tagEnd;

      const relType = (relTag.attrs.Type || '').toLowerCase();
      if (relType.includes('externallink')) {
        throw new RoleServiceHttpError(422, 'External workbook links are not allowed in spreadsheets.');
      }

      if (relTag.attrs.Id === relId) {
        if ((relTag.attrs.TargetMode || '').toLowerCase() === 'external') {
          throw new RoleServiceHttpError(422, 'External worksheet targets are not allowed.');
        }
        const rawTarget = (relTag.attrs.Target || '').replace(/\\/g, '/').trim();
        if (!rawTarget || rawTarget.includes('..')) {
          throw new RoleServiceHttpError(422, 'Invalid worksheet target path in workbook relationships.');
        }
        const cleanRelative = rawTarget.replace(/^\/+/, '').replace(/^(?:\.\/)+/, '').toLowerCase();
        const normalizedTarget = cleanRelative.startsWith('xl/')
          ? cleanRelative
          : `xl/${cleanRelative}`;
        if (entries.has(normalizedTarget)) {
          return normalizedTarget;
        }
      }
    }
  }

  // Fallback scan for standard sheet path
  for (const key of entries.keys()) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
      return key;
    }
  }
  throw new RoleServiceHttpError(422, 'Spreadsheet contains no readable worksheets.');
}

function parseSharedStrings(xmlText: string): string[] {
  assertSafeXml(xmlText);
  const strings: string[] = [];
  let cursor = 0;
  while (cursor < xmlText.length) {
    const siTag = findNextOpenTag(xmlText, 'si', cursor);
    if (!siTag) break;
    if (siTag.selfClosing) {
      strings.push('');
      cursor = siTag.tagEnd;
      continue;
    }
    const closeTag = findCloseTag(xmlText, siTag.tagName, siTag.tagEnd);
    if (!closeTag) break;
    const rawSi = xmlText.slice(siTag.tagEnd, closeTag.start);
    const val = sanitizeAndValidateCellText(extractTextTags(rawSi));
    strings.push(val);
    if (strings.length > MAX_SHARED_STRINGS) {
      throw new RoleServiceHttpError(422, 'Spreadsheet shared strings exceed safe limit.');
    }
    cursor = closeTag.end;
  }
  return strings;
}

function colLettersToIndex(cellRef: string): number | null {
  const match = cellRef.match(/^([A-Za-z]{1,3})\d+$/);
  if (!match) return null;
  const letters = match[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function extractTagInnerText(slice: string, tagName: string): string | null {
  const open = findNextOpenTag(slice, tagName, 0);
  if (!open || open.selfClosing) return null;
  const closeTag = findCloseTag(slice, open.tagName, open.tagEnd);
  if (!closeTag) return null;
  return decodeXmlEntities(slice.slice(open.tagEnd, closeTag.start));
}

function parseWorksheetXmlToMatrix(sheetXml: string, sharedStrings: string[]): string[][] {
  assertSafeXml(sheetXml);
  const matrix: string[][] = [];
  let rowCursor = 0;
  let cellCount = 0;

  while (rowCursor < sheetXml.length) {
    const rowTag = findNextOpenTag(sheetXml, 'row', rowCursor);
    if (!rowTag) break;
    if (rowTag.selfClosing) {
      rowCursor = rowTag.tagEnd;
      continue;
    }
    const rowClose = findCloseTag(sheetXml, rowTag.tagName, rowTag.tagEnd);
    if (!rowClose) break;

    if (matrix.length >= MAX_SPREADSHEET_ROWS) {
      throw new RoleServiceHttpError(
        422,
        `Spreadsheet exceeds maximum row limit of ${MAX_SPREADSHEET_ROWS}.`
      );
    }

    const rowContent = sheetXml.slice(rowTag.tagEnd, rowClose.start);
    const rowValues: string[] = [];
    let colCursor = 0;
    let implicitCol = 0;

    while (colCursor < rowContent.length) {
      const cTag = findNextOpenTag(rowContent, 'c', colCursor);
      if (!cTag) break;

      const parsedCol = cTag.attrs.r ? colLettersToIndex(cTag.attrs.r) : null;
      const colIdx = parsedCol !== null ? parsedCol : implicitCol;
      implicitCol = colIdx + 1;

      if (colIdx >= MAX_SPREADSHEET_COLS) {
        if (cTag.selfClosing) {
          colCursor = cTag.tagEnd;
          continue;
        }
        const cCloseSkip = findCloseTag(rowContent, cTag.tagName, cTag.tagEnd);
        if (!cCloseSkip) break;
        colCursor = cCloseSkip.end;
        continue;
      }

      if (cTag.selfClosing) {
        colCursor = cTag.tagEnd;
        continue;
      }

      const cClose = findCloseTag(rowContent, cTag.tagName, cTag.tagEnd);
      if (!cClose) break;

      cellCount++;
      if (cellCount > MAX_SHEET_CELLS) {
        throw new RoleServiceHttpError(422, 'Spreadsheet cell count exceeds safe limit.');
      }

      const cellBody = rowContent.slice(cTag.tagEnd, cClose.start);
      colCursor = cClose.end;

      // Never execute <f> formulas; validate <f> against dangerous DDE/external formulas
      const formulaText = extractTagInnerText(cellBody, 'f');
      if (formulaText !== null) {
        sanitizeAndValidateCellText(`=${formulaText.replace(/^=+/, '')}`);
      }

      const cellType = cTag.attrs.t || '';
      let valueText = '';

      if (cellType === 'inlineStr') {
        const isTag = findNextOpenTag(cellBody, 'is', 0);
        if (isTag && !isTag.selfClosing) {
          const isClose = findCloseTag(cellBody, isTag.tagName, isTag.tagEnd);
          const isSlice = isClose
            ? cellBody.slice(isTag.tagEnd, isClose.start)
            : cellBody.slice(isTag.tagEnd);
          valueText = extractTextTags(isSlice);
        }
      } else if (cellType === 'e') {
        valueText = '';
      } else {
        const rawV = extractTagInnerText(cellBody, 'v');
        if (rawV !== null) {
          if (cellType === 's') {
            const ssIdx = Number.parseInt(rawV.trim(), 10);
            valueText = Number.isFinite(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length
              ? sharedStrings[ssIdx]
              : '';
          } else if (cellType === 'b') {
            valueText = rawV.trim() === '1' ? 'TRUE' : 'FALSE';
          } else {
            valueText = rawV;
          }
        }
      }

      const cleanVal = cellType === 's' ? valueText : sanitizeAndValidateCellText(valueText);
      while (rowValues.length <= colIdx) {
        rowValues.push('');
      }
      rowValues[colIdx] = cleanVal;
    }

    if (rowValues.some(v => v !== '')) {
      matrix.push(rowValues);
    }
    rowCursor = rowClose.end;
  }

  return matrix;
}

export function matrixToSafeSpreadsheetData(matrix: string[][]): ParsedSpreadsheetData {
  if (matrix.length === 0) {
    return { rows: [], matrix: [] };
  }

  const headerRow = matrix[0];
  const headers = headerRow.map((cell, idx) => {
    const normalized = String(cell ?? '').trim();
    if (!normalized || DANGEROUS_PROTO_KEYS.has(normalized.toLowerCase())) {
      return `col_${idx + 1}`;
    }
    return normalized;
  });

  const rows: Record<string, unknown>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const rawRow = matrix[r];
    if (!rawRow.some(v => v !== '')) continue;
    // Null-prototype map guarantees prototype pollution immunity
    const obj = Object.create(null) as Record<string, unknown>;
    const maxCols = Math.max(headers.length, rawRow.length);
    for (let c = 0; c < Math.min(maxCols, MAX_SPREADSHEET_COLS); c++) {
      const rawKey = c < headers.length ? headers[c] : `col_${c + 1}`;
      const key = DANGEROUS_PROTO_KEYS.has(rawKey.toLowerCase()) ? `col_${c + 1}` : rawKey;
      obj[key] = c < rawRow.length ? rawRow[c] : '';
    }
    rows.push(obj);
  }

  return { rows, matrix };
}

export function parseXlsxBufferSafely(buffer: Buffer): ParsedSpreadsheetData {
  const entries = indexZipCentralDirectory(buffer, { rejectMacros: true });
  const budget = { remainingTotalBytes: MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES };

  const sheetPath = resolveFirstWorksheetEntryPath(entries, buffer, budget);

  const sharedStringsEntry = entries.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsEntry
    ? parseSharedStrings(extractZipEntryBuffer(buffer, sharedStringsEntry, budget).toString('utf8'))
    : [];

  const sheetEntry = entries.get(sheetPath);
  if (!sheetEntry) {
    throw new RoleServiceHttpError(422, 'Spreadsheet contains no worksheets. / शीट खाली है।');
  }
  const sheetXml = extractZipEntryBuffer(buffer, sheetEntry, budget).toString('utf8');
  const matrix = parseWorksheetXmlToMatrix(sheetXml, sharedStrings);
  return matrixToSafeSpreadsheetData(matrix);
}

export function parseCsvBufferSafely(buffer: Buffer): ParsedSpreadsheetData {
  let text = buffer.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          if (field.length < MAX_SPREADSHEET_CELL_CHARS) field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (field.length < MAX_SPREADSHEET_CELL_CHARS) field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      continue;
    }

    if (ch === ',') {
      if (row.length < MAX_SPREADSHEET_COLS) {
        row.push(sanitizeAndValidateCellText(field));
      }
      field = '';
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (row.length < MAX_SPREADSHEET_COLS) {
        row.push(sanitizeAndValidateCellText(field));
      }
      field = '';
      if (row.some(v => v !== '')) {
        if (matrix.length >= MAX_SPREADSHEET_ROWS) {
          throw new RoleServiceHttpError(
            422,
            `CSV exceeds maximum row limit of ${MAX_SPREADSHEET_ROWS}.`
          );
        }
        matrix.push(row);
      }
      row = [];
      continue;
    }

    if (field.length < MAX_SPREADSHEET_CELL_CHARS) {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    if (row.length < MAX_SPREADSHEET_COLS) {
      row.push(sanitizeAndValidateCellText(field));
    }
    if (row.some(v => v !== '')) {
      if (matrix.length >= MAX_SPREADSHEET_ROWS) {
        throw new RoleServiceHttpError(
          422,
          `CSV exceeds maximum row limit of ${MAX_SPREADSHEET_ROWS}.`
        );
      }
      matrix.push(row);
    }
  }

  return matrixToSafeSpreadsheetData(matrix);
}
