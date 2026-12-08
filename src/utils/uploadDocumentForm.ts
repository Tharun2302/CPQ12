// The PDF and its Word copy are stored together in one 16 MB MongoDB document, so the PDF stays small
export const MAX_UPLOAD_PDF_BYTES = 8 * 1024 * 1024;

export const UPLOADED_PDF_TEMPLATE_NAME = 'Uploaded PDF';

export interface UploadDocumentForm {
  company: string;
  clientName: string;
  clientEmail: string;
  totalCost: string;
}

export type UploadDocumentErrors = Partial<Record<keyof UploadDocumentForm | 'file', string>>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

export function validateUploadDocument(
  form: UploadDocumentForm,
  file: Pick<File, 'name' | 'type' | 'size'> | null
): UploadDocumentErrors {
  const errors: UploadDocumentErrors = {};

  if (!file) errors.file = 'Choose a PDF file.';
  else if (!isPdfFile(file)) errors.file = 'Only PDF files can be uploaded.';
  else if (file.size === 0) errors.file = 'This file is empty.';
  else if (file.size > MAX_UPLOAD_PDF_BYTES) errors.file = `This PDF is larger than ${MAX_UPLOAD_PDF_BYTES / (1024 * 1024)} MB.`;

  if (!form.company.trim()) errors.company = 'Company is required.';
  if (!form.clientName.trim()) errors.clientName = 'Contact name is required.';

  const email = form.clientEmail.trim();
  if (email && !EMAIL_PATTERN.test(email)) errors.clientEmail = 'Enter a valid email address.';

  const total = form.totalCost.trim();
  if (total && (!Number.isFinite(Number(total)) || Number(total) < 0)) {
    errors.totalCost = 'Total must be a number, 0 or more.';
  }

  return errors;
}

export function buildUploadedDocumentPayload(
  form: UploadDocumentForm,
  file: Pick<File, 'name' | 'size'>,
  fileData: string,
  docxFileData: string | null = null
) {
  const total = form.totalCost.trim();
  const word = docxFileData
    ? { docxFileData, docxFileName: file.name.replace(/\.pdf$/i, '') + '.docx' }
    : {};
  return {
    ...word,
    fileName: file.name,
    fileData,
    fileSize: file.size,
    company: form.company.trim(),
    clientName: form.clientName.trim(),
    clientEmail: form.clientEmail.trim(),
    templateName: UPLOADED_PDF_TEMPLATE_NAME,
    generatedDate: new Date().toISOString(),
    metadata: total ? { totalCost: Number(total) } : {},
  };
}
