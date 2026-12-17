import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { parseUploadedQuestionFile } from './documentImportService.ts';

test('parseUploadedQuestionFile extracts a single MCQ correctly from a minimal valid single-page PDF', async () => {
  const lines = [
    { y: 740, text: '1. What is two plus two?' },
    { y: 720, text: 'A. Three' },
    { y: 700, text: 'B. Four' },
    { y: 680, text: 'C. Five' },
    { y: 660, text: 'D. Six' },
    { y: 640, text: 'Answer: B' }
  ];

  const streamContent = [
    'BT',
    '/F1 12 Tf',
    ...lines.map(({ y, text }) => `1 0 0 1 50 ${y} Tm (${text}) Tj`),
    'ET'
  ].join('\n');

  const streamLen = Buffer.byteLength(streamContent, 'latin1');
  const obj1 = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  const obj2 = '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n';
  const obj3 =
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n';
  const obj4 = `4 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`;
  const obj5 = '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n';

  const header = '%PDF-1.4\n';
  let offset = Buffer.byteLength(header, 'latin1');
  const o1 = offset; offset += Buffer.byteLength(obj1, 'latin1');
  const o2 = offset; offset += Buffer.byteLength(obj2, 'latin1');
  const o3 = offset; offset += Buffer.byteLength(obj3, 'latin1');
  const o4 = offset; offset += Buffer.byteLength(obj4, 'latin1');
  const o5 = offset; offset += Buffer.byteLength(obj5, 'latin1');
  const xrefOffset = offset;

  const pdfBody = header + obj1 + obj2 + obj3 + obj4 + obj5;
  const xref =
    'xref\n0 6\n0000000000 65535 f \n' +
    `${String(o1).padStart(10, '0')} 00000 n \n` +
    `${String(o2).padStart(10, '0')} 00000 n \n` +
    `${String(o3).padStart(10, '0')} 00000 n \n` +
    `${String(o4).padStart(10, '0')} 00000 n \n` +
    `${String(o5).padStart(10, '0')} 00000 n \n`;
  const trailer = `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  const pdfBuffer = Buffer.from(pdfBody + xref + trailer, 'latin1');

  const result = await parseUploadedQuestionFile({
    fileName: 'sample.pdf',
    buffer: pdfBuffer
  });

  assert.equal(result.extractedCount, 1);
  assert.equal(result.questions.length, 1);
  assert.equal(result.questions[0].options.B, 'Four');
  assert.equal(result.questions[0].correctAnswer, 'B');
});
