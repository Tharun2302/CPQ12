// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import UploadDocumentDialog from '../../src/components/UploadDocumentDialog';

afterEach(cleanup);

function fillForm() {
  fireEvent.change(screen.getByLabelText(/Company/), { target: { value: 'Acme' } });
  fireEvent.change(screen.getByLabelText(/Contact name/), { target: { value: 'Jo' } });
  fireEvent.change(screen.getByLabelText(/Total/), { target: { value: '500' } });
}

function pickFile(file: File) {
  fireEvent.change(screen.getByLabelText(/PDF file/), { target: { files: [file] } });
}

const pdf = new File(['%PDF-1.4'], 'deal.pdf', { type: 'application/pdf' });

describe('UploadDocumentDialog', () => {
  it('saves the PDF with the typed details', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<UploadDocumentDialog onCancel={vi.fn()} onSave={onSave} toBase64={async () => 'B64'} toDocx={async () => 'DOCX64'} />);
    fillForm();
    pickFile(pdf);
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      fileName: 'deal.pdf',
      fileData: 'B64',
      docxFileData: 'DOCX64',
      docxFileName: 'deal.docx',
      company: 'Acme',
      clientName: 'Jo',
      templateName: 'Uploaded PDF',
      metadata: { totalCost: 500 },
    });
  });

  it('still saves the PDF when the Word conversion fails', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const toDocx = vi.fn().mockRejectedValue(new Error('no text'));
    render(<UploadDocumentDialog onCancel={vi.fn()} onSave={onSave} toBase64={async () => 'B64'} toDocx={toDocx} />);
    fillForm();
    pickFile(pdf);
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0].fileData).toBe('B64');
    expect(onSave.mock.calls[0][0].docxFileData).toBeUndefined();
  });

  it('does not save, and says why, when the converter is busy', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const busy = Object.assign(new Error('Busy. Please try again in a moment.'), { status: 429 });
    render(<UploadDocumentDialog onCancel={vi.fn()} onSave={onSave} toBase64={async () => 'B64'} toDocx={vi.fn().mockRejectedValue(busy)} />);
    fillForm();
    pickFile(pdf);
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(await screen.findByText('Busy. Please try again in a moment.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('does not save and shows errors when nothing is filled in', () => {
    const onSave = vi.fn();
    render(<UploadDocumentDialog onCancel={vi.fn()} onSave={onSave} toBase64={async () => 'B64'} />);
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Choose a PDF file.')).toBeTruthy();
    expect(screen.getByText('Company is required.')).toBeTruthy();
  });

  it('shows an error and stays open when the save fails', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('boom'));
    render(<UploadDocumentDialog onCancel={vi.fn()} onSave={onSave} toBase64={async () => 'B64'} toDocx={async () => null} />);
    fillForm();
    pickFile(pdf);
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(await screen.findByText('Could not upload this document. Please try again.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Upload' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
