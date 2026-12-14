// Generates small EPUB and PDF books for tests.
import { zipSync, strToU8 } from 'fflate';
import { PDFDocument, StandardFonts, PDFName, PDFHexString, PDFNull } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';

function pngCover(text = 'Cover') {
  const c = createCanvas(300, 450);
  const g = c.getContext('2d');
  g.fillStyle = '#336699';
  g.fillRect(0, 0, 300, 450);
  g.fillStyle = '#ffffff';
  g.font = '32px sans-serif';
  g.fillText(text, 40, 200);
  return c.toBuffer('image/png');
}

export function makeEpub({ title = 'The Test Book', author = 'Ada Writer', chapters } = {}) {
  const custom = !!chapters;
  chapters ??= [
    {
      title: 'Chapter One',
      html: `<h1 id="c1">Chapter One</h1>
        <p>It was a bright cold day in April. The clocks were striking thirteen!</p>
        <p>Mr. Smith walked home, slowly; he was tired, hungry and wet. Did he care? <span id="mid">No</span>, not at all.</p>`,
    },
    {
      title: 'Chapter Two',
      html: `<h1>Chapter Two</h1><p>Second chapter text with an extraordinarily long word: incomprehensibilities.</p>
        <p>The number 1,234 appears here. &ldquo;Hello,&rdquo; she said.</p>`,
    },
  ];
  const files = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="id">urn:uuid:12345</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>en</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    ${chapters.map((c, i) => `<item id="ch${i + 1}" href="text/ch${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('\n    ')}
  </manifest>
  <spine>
    ${chapters.map((c, i) => `<itemref idref="ch${i + 1}"/>`).join('\n    ')}
  </spine>
</package>`),
    'OEBPS/nav.xhtml': strToU8(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Nav</title></head>
<body><nav epub:type="toc"><ol>
${chapters.map((c, i) => `<li><a href="text/ch${i + 1}.xhtml">${c.title}</a>${i === 0 && !custom ? '<ol><li><a href="text/ch1.xhtml#mid">Middle</a></li></ol>' : ''}</li>`).join('\n')}
</ol></nav></body></html>`),
    'OEBPS/images/cover.png': pngCover(title),
  };
  chapters.forEach((c, i) => {
    files[`OEBPS/text/ch${i + 1}.xhtml`] = strToU8(`<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${c.title}</title><style>p{margin:0}</style><script>var x = "do not read";</script></head>
<body>${c.html}</body></html>`);
  });
  return Buffer.from(zipSync(files));
}

/** A text PDF with running headers, page numbers, a hyphenated line break and an outline. */
export async function makeTextPdf({ pages = 4, title = 'PDF Test Book', author = 'Pat Author' } = {}) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setAuthor(author);
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const pageRefs = [];
  for (let p = 1; p <= pages; p++) {
    const page = doc.addPage([420, 600]);
    pageRefs.push(page.ref);
    page.drawText('The Running Header', { x: 50, y: 570, size: 9, font });
    page.drawText(`Section ${p}`, { x: 50, y: 520, size: 20, font });
    const lines = [
      `This is the first para-`,
      `graph of page ${p}. It has two sentences in`,
      `it and continues across several lines of text`,
      `until it ends right here.`,
    ];
    let y = 480;
    for (const l of lines) {
      page.drawText(l, { x: 50, y, size: 12, font });
      y -= 15;
    }
    y -= 15;
    const second = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'][(p - 1) % 6];
    page.drawText(`${second} paragraph starts after a gap. Short.`, { x: 50, y, size: 12, font });
    page.drawText(String(p), { x: 205, y: 30, size: 9, font });
  }
  // Outline (bookmarks): one entry per page.
  const ctx = doc.context;
  const outlineRef = ctx.nextRef();
  const itemRefs = pageRefs.map(() => ctx.nextRef());
  itemRefs.forEach((ref, i) => {
    const dict = {
      Title: PDFHexString.fromText(`Section ${i + 1}`),
      Parent: outlineRef,
      Dest: ctx.obj([pageRefs[i], PDFName.of('XYZ'), PDFNull, PDFNull, PDFNull]),
    };
    if (i > 0) dict.Prev = itemRefs[i - 1];
    if (i < itemRefs.length - 1) dict.Next = itemRefs[i + 1];
    ctx.assign(ref, ctx.obj(dict));
  });
  ctx.assign(
    outlineRef,
    ctx.obj({ Type: 'Outlines', First: itemRefs[0], Last: itemRefs[itemRefs.length - 1], Count: itemRefs.length }),
  );
  doc.catalog.set(PDFName.of('Outlines'), outlineRef);
  return Buffer.from(await doc.save());
}

/** A "scanned" PDF: pages that contain only an image, no text layer. */
export async function makeScannedPdf() {
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(pngCover('Scanned page'));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage([300, 450]);
    page.drawImage(img, { x: 0, y: 0, width: 300, height: 450 });
  }
  return Buffer.from(await doc.save());
}
