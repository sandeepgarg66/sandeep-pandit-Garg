import path from 'node:path';
import mammoth from 'mammoth';
import type { RoleStoreAdapter, VerifiedCallerToken } from './firebaseAdmin.ts';
import { RoleServiceHttpError, resolveVerifiedEducator } from './roleService.ts';
import {
  parseBulkTextToQuestionsPure,
  parseSpreadsheetRowsToQuestions,
  applyQuestionBankFlags,
  type StagedQuestionItem
} from '../src/lib/questionParser.ts';
import {
  DEFAULT_QUESTION_MARKS,
  resolveQuestionMarks,
  validatePositiveMarks
} from '../src/lib/questionMarks.ts';
import {
  MAX_SPREADSHEET_ROWS,
  parseCsvBufferSafely,
  parseXlsxBufferSafely,
  verifySafeDocxZipArchive
} from './safeSpreadsheetParser.ts';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB in-memory limit
export const MAX_PDF_PAGES = 150;
export const MAX_EXTRACTED_TEXT_CHARS = 2_000_000;
const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.csv', '.json', '.txt']);

export interface ParseQuestionFileInput {
  fileName: string;
  mimeType?: string;
  buffer: Buffer;
  defaultSubject?: string;
  defaultTopic?: string;
  defaultDifficulty?: 'Easy' | 'Medium' | 'Hard';
  defaultMarks?: number;
}

export interface ParseQuestionFileResult {
  fileName: string;
  fileType: string;
  extractedCount: number;
  questions: StagedQuestionItem[];
  warnings: string[];
}

// Cached PDF.js library & worker initialization promise with retry support
let pdfjsLibModuleCache: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null;

async function getPdfjsLib() {
  if (!pdfjsLibModuleCache) {
    pdfjsLibModuleCache = (async () => {
      const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
      (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= pdfjsWorker;
      return pdfjsLib;
    })().catch(err => {
      pdfjsLibModuleCache = null;
      throw err;
    });
  }
  return pdfjsLibModuleCache;
}

async function extractTextFromPdfBuffer(buffer: Buffer): Promise<{ text: string; numPages: number }> {
  let pdfjsLib: typeof import('pdfjs-dist/legacy/build/pdf.mjs');
  try {
    pdfjsLib = await getPdfjsLib();
  } catch {
    throw new RoleServiceHttpError(
      503,
      'PDF document import library is currently unavailable. / PDF आयात सेवा वर्तमान में अनुपलब्ध है।'
    );
  }

  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0
  });

  let pdfDoc: Awaited<typeof loadingTask.promise> | null = null;
  let numPages = 0;
  const pageTexts: string[] = [];
  let totalChars = 0;

  try {
    pdfDoc = await loadingTask.promise;
    numPages = pdfDoc.numPages || 0;
    if (numPages > MAX_PDF_PAGES) {
      throw new RoleServiceHttpError(
        422,
        `PDF page count (${numPages}) exceeds the maximum supported limit of ${MAX_PDF_PAGES} pages.`
      );
    }
    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';

      for (const item of textContent.items as Array<{ str?: string; hasEOL?: boolean }>) {
        if (typeof item.str !== 'string') continue;
        currentLine += item.str;
        if (item.hasEOL) {
          lines.push(currentLine.trim());
          currentLine = '';
        } else if (item.str && !item.str.endsWith(' ')) {
          currentLine += ' ';
        }
      }
      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }
      const pageJoined = lines.filter(Boolean).join('\n');
      totalChars += pageJoined.length;
      if (totalChars > MAX_EXTRACTED_TEXT_CHARS) {
        throw new RoleServiceHttpError(
          422,
          'Extracted PDF text exceeds maximum supported character limit.'
        );
      }
      pageTexts.push(pageJoined);
    }
  } finally {
    await pdfDoc?.cleanup().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }

  return {
    text: pageTexts.join('\n\n'),
    numPages
  };
}

function parseJsonQuestionBuffer(
  text: string,
  defaultSubject: string,
  defaultTopic: string,
  defaultDifficulty: 'Easy' | 'Medium' | 'Hard',
  defaultMarks: number = DEFAULT_QUESTION_MARKS
): StagedQuestionItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RoleServiceHttpError(
      400,
      'Invalid JSON file format. / अमान्य JSON फ़ाइल फॉर्मेट।'
    );
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).questions)
    ? ((parsed as Record<string, unknown>).questions as unknown[])
    : null;

  if (!rawList) {
    throw new RoleServiceHttpError(
      400,
      'JSON must be an array of question objects or { "questions": [...] }. / JSON में प्रश्नों की array होनी चाहिए।'
    );
  }
  if (rawList.length > MAX_SPREADSHEET_ROWS) {
    throw new RoleServiceHttpError(
      422,
      `JSON question list exceeds maximum limit of ${MAX_SPREADSHEET_ROWS} entries.`
    );
  }

  const stamp = Date.now();
  const mapped: StagedQuestionItem[] = [];

  rawList.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Record<string, unknown>;
    const opts = item.options && typeof item.options === 'object' ? (item.options as Record<string, unknown>) : {};
    const A = String(opts.A ?? '').trim();
    const B = String(opts.B ?? '').trim();
    const C = String(opts.C ?? '').trim();
    const D = String(opts.D ?? '').trim();
    const rawAns = String(item.correctAnswer ?? '').trim().toUpperCase();
    const correctAnswer = rawAns === 'A' || rawAns === 'B' || rawAns === 'C' || rawAns === 'D' ? rawAns : '';
    const statement = String(item.statement || item.question || '').trim();
    if (!statement) return;

    const missingOption = !A || !B || !C || !D;
    const missingAnswer = !correctAnswer;
    const diffRaw = item.difficulty;
    const difficulty = diffRaw === 'Easy' || diffRaw === 'Medium' || diffRaw === 'Hard' ? diffRaw : defaultDifficulty;

    mapped.push({
      id: `staged-file-json-${stamp}-${idx}`,
      statement,
      statementHindi: typeof item.statementHindi === 'string' ? item.statementHindi.trim() || undefined : undefined,
      options: { A, B, C, D },
      correctAnswer,
      explanation: String(item.explanation || 'Refer to standard curriculum material for review.').trim(),
      subject: String(item.subject || defaultSubject).trim(),
      topic: String(item.topic || defaultTopic).trim(),
      difficulty,
      marks: resolveQuestionMarks(item.marks, defaultMarks),
      selected: !missingAnswer && !missingOption,
      source: 'file',
      validationFlags: {
        missingAnswer,
        missingOption,
        uncertainAnswer: false,
        duplicate: false
      }
    });
  });

  return applyQuestionBankFlags(mapped);
}

export async function parseUploadedQuestionFile(
  input: ParseQuestionFileInput
): Promise<ParseQuestionFileResult> {
  const safeFileName = path.basename((input.fileName || '').trim());
  if (!safeFileName) {
    throw new RoleServiceHttpError(400, 'File name is required. / फ़ाइल का नाम आवश्यक है।');
  }

  const ext = path.extname(safeFileName).toLowerCase();
  if (ext === '.doc') {
    throw new RoleServiceHttpError(
      400,
      'Legacy binary .doc format is not supported. Please save as .docx and re-upload. / पुराना .doc फॉर्मेट समर्थित नहीं है, कृपया .docx में सेव करके अपलोड करें।'
    );
  }
  if (!SUPPORTED_EXTENSIONS.has(ext)) {
    throw new RoleServiceHttpError(
      400,
      `Unsupported file format (${ext || 'unknown'}). Allowed: PDF, DOCX, XLSX, CSV, JSON, TXT. / यह फ़ाइल फॉर्मेट समर्थित नहीं है।`
    );
  }

  if (!input.buffer || input.buffer.length === 0) {
    throw new RoleServiceHttpError(400, 'Uploaded file is empty. / अपलोड की गई फ़ाइल खाली है।');
  }
  if (input.buffer.length > MAX_UPLOAD_BYTES) {
    throw new RoleServiceHttpError(
      413,
      'File exceeds the 8 MB maximum upload limit. / फ़ाइल का आकार 8 MB की अधिकतम सीमा से अधिक है।'
    );
  }

  const defaultSubject = (input.defaultSubject || 'Uploaded Document').trim();
  const defaultTopic = (input.defaultTopic || safeFileName.replace(/\.[^/.]+$/, '') || 'General Topic').trim();
  const defaultDifficulty = input.defaultDifficulty || 'Medium';
  let defaultMarks = DEFAULT_QUESTION_MARKS;
  if (input.defaultMarks !== undefined) {
    const marksCheck = validatePositiveMarks(input.defaultMarks);
    if (!marksCheck.valid || marksCheck.value === undefined) {
      throw new RoleServiceHttpError(400, marksCheck.error || 'Marks must be a positive number.');
    }
    defaultMarks = marksCheck.value;
  }
  const warnings: string[] = [];
  let questions: StagedQuestionItem[] = [];

  if (ext === '.pdf') {
    let pdfData: { text: string; numPages: number };
    try {
      pdfData = await extractTextFromPdfBuffer(input.buffer);
    } catch (err) {
      if (err instanceof RoleServiceHttpError) throw err;
      throw new RoleServiceHttpError(
        422,
        'Could not read this PDF file. It may be corrupted or password-protected. / यह PDF पढ़ी नहीं जा सकी। संभवतः फ़ाइल खराब या पासवर्ड-सुरक्षित है।'
      );
    }

    const nonWhitespaceChars = pdfData.text.replace(/\s+/g, '').length;
    if (pdfData.numPages > 0 && nonWhitespaceChars < 40) {
      throw new RoleServiceHttpError(
        422,
        'Scanned or image-only PDF detected: No selectable text found. Please upload a text-based PDF, DOCX, XLSX, or use Bulk Copy-Paste. / यह स्कैन की गई (Image-only) PDF लगती है जिसमें टेक्स्ट नहीं पढ़ा जा सका। कृपया टेक्स्ट-आधारित PDF, DOCX या XLSX अपलोड करें।'
      );
    }

    questions = parseBulkTextToQuestionsPure(
      pdfData.text,
      defaultSubject,
      defaultTopic,
      defaultDifficulty,
      'file',
      defaultMarks
    );
  } else if (ext === '.docx') {
    verifySafeDocxZipArchive(input.buffer);
    let rawText = '';
    try {
      const result = await mammoth.extractRawText({ buffer: input.buffer });
      rawText = result.value || '';
    } catch {
      throw new RoleServiceHttpError(
        422,
        'Could not parse DOCX document. Please check that the file is a valid Word (.docx) document. / यह DOCX फ़ाइल पढ़ी नहीं जा सकी।'
      );
    }

    if (rawText.length > MAX_EXTRACTED_TEXT_CHARS) {
      throw new RoleServiceHttpError(
        422,
        'Extracted DOCX text exceeds maximum supported character limit.'
      );
    }

    if (rawText.replace(/\s+/g, '').length < 15) {
      throw new RoleServiceHttpError(
        422,
        'No readable question text was found inside this DOCX document. / इस DOCX फ़ाइल में कोई पढ़ने योग्य प्रश्न टेक्स्ट नहीं मिला।'
      );
    }

    questions = parseBulkTextToQuestionsPure(
      rawText,
      defaultSubject,
      defaultTopic,
      defaultDifficulty,
      'file',
      defaultMarks
    );
  } else if (ext === '.xlsx' || ext === '.csv') {
    let parsedSheet: { rows: Record<string, unknown>[]; matrix: string[][] };
    try {
      parsedSheet =
        ext === '.xlsx'
          ? parseXlsxBufferSafely(input.buffer)
          : parseCsvBufferSafely(input.buffer);
    } catch (err) {
      if (err instanceof RoleServiceHttpError) throw err;
      throw new RoleServiceHttpError(
        422,
        'Could not read spreadsheet file. Please verify the XLSX/CSV structure. / स्प्रेडशीट फ़ाइल पढ़ी नहीं जा सकी।'
      );
    }

    if (parsedSheet.matrix.length === 0) {
      throw new RoleServiceHttpError(422, 'Spreadsheet contains no worksheets. / शीट खाली है।');
    }

    questions = parseSpreadsheetRowsToQuestions(
      parsedSheet.rows,
      defaultSubject,
      defaultTopic,
      defaultDifficulty,
      defaultMarks
    );

    // Fallback: if single-column unstructured MCQ text was pasted into spreadsheet rows
    if (questions.length === 0) {
      const flattened = parsedSheet.matrix
        .map(r => (Array.isArray(r) ? r.map(c => String(c ?? '').trim()).filter(Boolean).join(' ') : ''))
        .filter(Boolean)
        .join('\n');
      questions = parseBulkTextToQuestionsPure(
        flattened,
        defaultSubject,
        defaultTopic,
        defaultDifficulty,
        'file',
        defaultMarks
      );
    }
  } else if (ext === '.json') {
    questions = parseJsonQuestionBuffer(
      input.buffer.toString('utf-8'),
      defaultSubject,
      defaultTopic,
      defaultDifficulty,
      defaultMarks
    );
  } else {
    // .txt
    const text = input.buffer.toString('utf-8');
    if (text.length > MAX_EXTRACTED_TEXT_CHARS) {
      throw new RoleServiceHttpError(422, 'Text file exceeds maximum supported character limit.');
    }
    questions = parseBulkTextToQuestionsPure(
      text,
      defaultSubject,
      defaultTopic,
      defaultDifficulty,
      'file',
      defaultMarks
    );
  }

  if (questions.length === 0) {
    throw new RoleServiceHttpError(
      422,
      'No MCQs could be recognized in this file. Ensure numbered questions with options A–D or tabular columns (statement, optionA..D, correctAnswer) are present. / इस फ़ाइल से कोई MCQ पहचाना नहीं जा सका। कृपया प्रश्न और विकल्प A–D फॉर्मेट जाँचें।'
    );
  }

  const flaggedCount = questions.filter(
    q => q.validationFlags.missingAnswer || q.validationFlags.missingOption || q.validationFlags.uncertainAnswer
  ).length;
  if (flaggedCount > 0) {
    warnings.push(
      `${flaggedCount} question(s) were flagged for missing options, uncertain answer key, or missing correct answer. Review them before saving.`
    );
  }

  return {
    fileName: safeFileName,
    fileType: ext.replace('.', '').toUpperCase(),
    extractedCount: questions.length,
    questions,
    warnings
  };
}

export async function executeParseQuestionFile(params: {
  callerToken: VerifiedCallerToken;
  store: RoleStoreAdapter;
  body: {
    fileName?: unknown;
    mimeType?: unknown;
    contentBase64?: unknown;
    fileDataBase64?: unknown;
    defaultSubject?: unknown;
    defaultTopic?: unknown;
    defaultDifficulty?: unknown;
    defaultMarks?: unknown;
  };
}): Promise<{ success: true; totalExtracted: number } & ParseQuestionFileResult> {
  await resolveVerifiedEducator(params.callerToken, params.store);

  const fileName = typeof params.body.fileName === 'string' ? params.body.fileName : '';
  const mimeType = typeof params.body.mimeType === 'string' ? params.body.mimeType : undefined;
  const rawContent =
    typeof params.body.contentBase64 === 'string'
      ? params.body.contentBase64
      : typeof params.body.fileDataBase64 === 'string'
      ? params.body.fileDataBase64
      : '';
  const contentBase64 = rawContent.trim();

  if (!contentBase64) {
    throw new RoleServiceHttpError(400, 'File payload is missing. / फ़ाइल डेटा प्राप्त नहीं हुआ।');
  }

  let defaultMarks = DEFAULT_QUESTION_MARKS;
  if (params.body.defaultMarks !== undefined && params.body.defaultMarks !== '') {
    const marksCheck = validatePositiveMarks(params.body.defaultMarks);
    if (!marksCheck.valid || marksCheck.value === undefined) {
      throw new RoleServiceHttpError(400, marksCheck.error || 'Marks must be a positive number.');
    }
    defaultMarks = marksCheck.value;
  }

  const pureBase64 = contentBase64.includes(',') ? contentBase64.split(',').pop() || '' : contentBase64;
  if (pureBase64.length > 11_500_000) {
    throw new RoleServiceHttpError(
      413,
      'File exceeds the 8 MB maximum upload limit. / फ़ाइल का आकार 8 MB की अधिकतम सीमा से अधिक है।'
    );
  }
  const buffer = Buffer.from(pureBase64, 'base64');

  const diffRaw = params.body.defaultDifficulty;
  const defaultDifficulty: 'Easy' | 'Medium' | 'Hard' =
    diffRaw === 'Easy' || diffRaw === 'Medium' || diffRaw === 'Hard' ? diffRaw : 'Medium';

  const result = await parseUploadedQuestionFile({
    fileName,
    mimeType,
    buffer,
    defaultSubject: typeof params.body.defaultSubject === 'string' ? params.body.defaultSubject : undefined,
    defaultTopic: typeof params.body.defaultTopic === 'string' ? params.body.defaultTopic : undefined,
    defaultDifficulty,
    defaultMarks
  });

  return {
    success: true,
    totalExtracted: result.extractedCount,
    ...result
  };
}
