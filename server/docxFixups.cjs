const PizZip = require('pizzip');

// Measured on a real agreement: body paragraphs land this far above where the PDF had them
const BODY_TEXT_DROP_TWIPS = 91;

const PICTURE_STRETCH = /(?:<a:srcRect\s*\/>)?\s*<a:stretch>\s*<a:fillRect([^>]*)\/>\s*<\/a:stretch>/g;

function insetOf(attrs, name) {
  const match = new RegExp(`\\b${name}="(-?\\d+)"`).exec(attrs);
  return match ? Number(match[1]) / 100000 : 0;
}

const toCrop = (value) => Math.round(Math.min(0.99, Math.max(0, value)) * 100000);

// OnlyOffice describes a cropped picture as a stretch with negative insets, which editors ignore,
// so the whole picture gets squeezed into the visible box. A real crop shows it correctly.
function fixPictureCrops(xml) {
  return xml.replace(PICTURE_STRETCH, (whole, attrs) => {
    const l = insetOf(attrs, 'l');
    const t = insetOf(attrs, 't');
    const r = insetOf(attrs, 'r');
    const b = insetOf(attrs, 'b');
    if (l >= 0 && t >= 0 && r >= 0 && b >= 0) return whole;

    const width = 1 - l - r;
    const height = 1 - t - b;
    if (width <= 0 || height <= 0) return whole;

    const crops = { l: toCrop(-l / width), t: toCrop(-t / height), r: toCrop(-r / width), b: toCrop(-b / height) };
    const attrsOut = Object.entries(crops)
      .filter(([, value]) => value > 0)
      .map(([key, value]) => ` ${key}="${value}"`)
      .join('');
    return `<a:srcRect${attrsOut}/><a:stretch><a:fillRect/></a:stretch>`;
  });
}

// Pages come out with a zero top margin, which leaves flowed text sitting too high
function dropBodyText(xml) {
  return xml.replace(/<w:pgMar([^>]*?)\bw:top="0"/g, `<w:pgMar$1w:top="${BODY_TEXT_DROP_TWIPS}"`);
}

function applyDocxFixups(docxBuffer) {
  const zip = new PizZip(docxBuffer);
  const parts = Object.keys(zip.files).filter((name) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(name));

  for (const name of parts) {
    let xml = zip.file(name).asText();
    xml = fixPictureCrops(xml);
    if (name === 'word/document.xml') xml = dropBodyText(xml);
    zip.file(name, xml);
  }
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { applyDocxFixups, fixPictureCrops, dropBodyText, BODY_TEXT_DROP_TWIPS };
