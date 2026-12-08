import { describe, it, expect } from 'vitest';
import {
  MAX_UPLOAD_PDF_BYTES,
  buildUploadedDocumentPayload,
  validateUploadDocument,
} from '../../src/utils/uploadDocumentForm';

const goodForm = { company: 'Acme', clientName: 'Jo', clientEmail: 'jo@acme.com', totalCost: '1000' };
const goodFile = { name: 'deal.pdf', type: 'application/pdf', size: 2048 };

describe('validateUploadDocument', () => {
  it('accepts a complete form with a PDF', () => {
    expect(validateUploadDocument(goodForm, goodFile)).toEqual({});
  });

  it('accepts a PDF whose browser type is empty but name ends in .pdf', () => {
    expect(validateUploadDocument(goodForm, { ...goodFile, type: '' })).toEqual({});
  });

  it('allows email and total to be blank', () => {
    expect(validateUploadDocument({ ...goodForm, clientEmail: '', totalCost: '' }, goodFile)).toEqual({});
  });

  it('requires a file', () => {
    expect(validateUploadDocument(goodForm, null).file).toBeDefined();
  });

  it('accepts a Word .docx file by type or by name', () => {
    const docxType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    expect(validateUploadDocument(goodForm, { name: 'deal.docx', type: docxType, size: 10 })).toEqual({});
    expect(validateUploadDocument(goodForm, { name: 'Deal.DOCX', type: '', size: 10 })).toEqual({});
  });

  it('rejects other files, including old .doc', () => {
    expect(validateUploadDocument(goodForm, { name: 'deal.txt', type: 'text/plain', size: 10 }).file).toMatch(/PDF or Word/);
    expect(validateUploadDocument(goodForm, { name: 'deal.doc', type: 'application/msword', size: 10 }).file).toMatch(/PDF or Word/);
  });

  it('rejects empty and oversized files', () => {
    expect(validateUploadDocument(goodForm, { ...goodFile, size: 0 }).file).toBeDefined();
    expect(validateUploadDocument(goodForm, { ...goodFile, size: MAX_UPLOAD_PDF_BYTES + 1 }).file).toBeDefined();
  });

  it('requires company and contact name', () => {
    const errors = validateUploadDocument({ ...goodForm, company: '  ', clientName: '' }, goodFile);
    expect(errors.company).toBeDefined();
    expect(errors.clientName).toBeDefined();
  });

  it('rejects a bad email and a bad total', () => {
    expect(validateUploadDocument({ ...goodForm, clientEmail: 'nope' }, goodFile).clientEmail).toBeDefined();
    expect(validateUploadDocument({ ...goodForm, totalCost: '-5' }, goodFile).totalCost).toBeDefined();
    expect(validateUploadDocument({ ...goodForm, totalCost: 'abc' }, goodFile).totalCost).toBeDefined();
  });
});

describe('buildUploadedDocumentPayload', () => {
  it('trims fields, labels the template, and parses the total', () => {
    const payload = buildUploadedDocumentPayload(
      { company: ' Acme ', clientName: ' Jo ', clientEmail: ' jo@acme.com ', totalCost: '1234.5' },
      goodFile,
      'BASE64'
    );
    expect(payload).toMatchObject({
      fileName: 'deal.pdf',
      fileData: 'BASE64',
      fileSize: 2048,
      company: 'Acme',
      clientName: 'Jo',
      clientEmail: 'jo@acme.com',
      templateName: 'Uploaded PDF',
      metadata: { totalCost: 1234.5 },
    });
  });

  it('keeps the Word file as the editable copy and names the PDF after it', () => {
    const payload = buildUploadedDocumentPayload(goodForm, { name: 'Deal.docx', type: '', size: 900 }, 'PDF64', 'WORD64', 4096);
    expect(payload).toMatchObject({
      fileName: 'Deal.pdf',
      fileData: 'PDF64',
      fileSize: 4096,
      docxFileData: 'WORD64',
      docxFileName: 'Deal.docx',
      templateName: 'Uploaded Word',
    });
  });

  it('leaves metadata empty when no total is given', () => {
    expect(buildUploadedDocumentPayload({ ...goodForm, totalCost: '' }, goodFile, 'X').metadata).toEqual({});
  });
});
