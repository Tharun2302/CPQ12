import { describe, it, expect } from 'vitest';
import PizZip from 'pizzip';
import fixups from '../../server/docxFixups.cjs';

const { applyDocxFixups, fixPictureCrops, dropBodyText, BODY_TEXT_DROP_TWIPS } = fixups as any;

const stretch = (attrs: string) => `<a:srcRect/><a:stretch><a:fillRect ${attrs}/></a:stretch>`;

describe('fixPictureCrops', () => {
  it('turns a negative right inset into a right crop so the picture keeps its shape', () => {
    // The picture is 2.21355 times as wide as the box, so the box shows 45.17% of it
    const out = fixPictureCrops(stretch('l="0" r="-121355" t="0" b="0"'));
    expect(out).toBe('<a:srcRect r="54824"/><a:stretch><a:fillRect/></a:stretch>');
  });

  it('crops the top when the top inset is negative', () => {
    expect(fixPictureCrops(stretch('l="0" r="0" t="-119" b="0"'))).toContain('<a:srcRect t="119"/>');
  });

  it('combines several negative insets', () => {
    const out = fixPictureCrops(stretch('l="-50000" r="-50000" t="0" b="0"'));
    expect(out).toContain('l="25000"');
    expect(out).toContain('r="25000"');
  });

  it('leaves pictures without negative insets alone', () => {
    const plain = stretch('l="0" r="0" t="0" b="0"');
    expect(fixPictureCrops(plain)).toBe(plain);
    const shrunk = stretch('l="10000" r="10000" t="0" b="0"');
    expect(fixPictureCrops(shrunk)).toBe(shrunk);
  });
});

describe('dropBodyText', () => {
  it('gives zero top margins a small top margin', () => {
    const xml = '<w:pgMar w:top="0" w:right="0" w:bottom="0" w:left="0" w:header="0"/>';
    expect(dropBodyText(xml)).toBe(`<w:pgMar w:top="${BODY_TEXT_DROP_TWIPS}" w:right="0" w:bottom="0" w:left="0" w:header="0"/>`);
  });

  it('keeps margins that are already set', () => {
    const xml = '<w:pgMar w:top="1440" w:right="0"/>';
    expect(dropBodyText(xml)).toBe(xml);
  });
});

describe('applyDocxFixups', () => {
  function docx(documentXml: string, headerXml: string) {
    const zip = new PizZip();
    zip.file('word/document.xml', documentXml);
    zip.file('word/header1.xml', headerXml);
    zip.file('word/styles.xml', '<styles w:top="0"/>');
    return zip.generate({ type: 'nodebuffer' });
  }

  it('fixes the document and headers and leaves other parts untouched', () => {
    const out = applyDocxFixups(
      docx(`<w:pgMar w:top="0" w:left="0"/>${stretch('l="0" r="-121355" t="0" b="0"')}`, stretch('l="0" r="-100000" t="0" b="0"'))
    );
    const zip = new PizZip(out);
    expect(zip.file('word/document.xml')!.asText()).toContain(`w:top="${BODY_TEXT_DROP_TWIPS}"`);
    expect(zip.file('word/document.xml')!.asText()).toContain('<a:srcRect r="54824"/>');
    expect(zip.file('word/header1.xml')!.asText()).toContain('<a:srcRect r="50000"/>');
    expect(zip.file('word/styles.xml')!.asText()).toBe('<styles w:top="0"/>');
  });

  it('throws on something that is not a Word file so the caller can keep the original', () => {
    expect(() => applyDocxFixups(Buffer.from('not a zip'))).toThrow();
  });
});
