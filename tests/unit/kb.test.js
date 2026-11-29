import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  htmlToDocument,
  extractFile,
  detectFileType,
  rowsToText,
  csvToRows,
  youtubeId,
} from '../../src/modules/kb/extract.js';
import { chunkText, MAX_CHARS } from '../../src/modules/kb/chunk.js';
import { cosine, toBlob, fromBlob, rrf } from '../../src/modules/kb/vectors.js';
import { parseRobots, robotsAllows, normalizeUrl } from '../../src/modules/kb/crawler.js';
import { fulltextQuery } from '../../src/modules/kb/retrieval.js';
import { heuristicFaqs } from '../../src/modules/kb/faq.js';
import { terms, redactPII } from '../../src/lib/text.js';

describe('HTML extraction', () => {
  const html = `<!doctype html><html lang="en"><head><title>Iya Bisi's Kitchen | Menu</title><meta name="description" content="Home-style Nigerian food in Surulere.">
  <meta name="theme-color" content="#c2410c"><script>var x = "secret";</script><style>.a{}</style></head>
  <body><header><nav><a href="/about">About</a></nav></header>
  <main><h1>Our Menu</h1><p>Jollof rice &amp; chicken costs ₦3,500.</p><ul><li>Pounded yam</li><li>Egusi soup</li></ul>
  <h2>Delivery</h2><p>We deliver to Yaba &amp; Surulere.</p><a href="/order?utm_source=x#top">Order</a></main>
  <footer>© 2026 Footer text</footer></body></html>`;
  const doc = htmlToDocument(html, 'https://iyabisi.example/menu');

  it('keeps main content and headings, drops scripts/nav/footer', () => {
    expect(doc.title).toBe("Iya Bisi's Kitchen | Menu");
    expect(doc.description).toBe('Home-style Nigerian food in Surulere.');
    expect(doc.text).toContain('## Our Menu');
    expect(doc.text).toContain('Jollof rice & chicken costs ₦3,500.');
    expect(doc.text).toContain('- Pounded yam');
    expect(doc.text).not.toMatch(/secret|Footer text|About/);
    expect(doc.lang).toBe('en');
    expect(doc.themeColor).toBe('#c2410c');
  });

  it('resolves links to absolute URLs', () => {
    expect(doc.links).toContain('https://iyabisi.example/order?utm_source=x');
    expect(
      normalizeUrl('https://iyabisi.example/order?utm_source=x#top', 'https://iyabisi.example'),
    ).toBe('https://iyabisi.example/order');
    expect(normalizeUrl('https://other.example/x', 'https://iyabisi.example')).toBeNull();
    expect(normalizeUrl('https://iyabisi.example/logo.png', 'https://iyabisi.example')).toBeNull();
    expect(normalizeUrl('https://www.iyabisi.example/menu', 'https://iyabisi.example')).toBe(
      'https://www.iyabisi.example/menu',
    );
  });
});

describe('file extraction', () => {
  it('reads CSV and turns rows into labelled lines', async () => {
    const buf = Buffer.from(
      'Name,Price,Description\nJollof Rice,3500,Smoky party jollof\nSuya,2000,"Spicy, grilled"\n',
    );
    expect(await detectFileType(buf, 'menu.csv')).toBe('csv');
    const [doc] = await extractFile(buf, 'csv', 'menu.csv');
    expect(doc.text).toContain('Name: Jollof Rice; Price: 3500; Description: Smoky party jollof');
    expect(doc.text).toContain('Description: Spicy, grilled');
  });

  it('rejects binary content pretending to be text', async () => {
    expect(await detectFileType(Buffer.from([0, 1, 2, 3, 0, 9]), 'evil.txt')).toBeNull();
    expect(await detectFileType(Buffer.from('MZ\x90\x00'), 'tool.exe')).toBeNull();
  });

  it('reads PPTX slides and XLSX sheets', async () => {
    const pptx = new JSZip();
    pptx.file('[Content_Types].xml', '<Types/>');
    pptx.file(
      'ppt/slides/slide1.xml',
      '<p:sld><a:p><a:r><a:t>Opening hours</a:t></a:r></a:p><a:p><a:r><a:t>Mon–Sat 9am–9pm</a:t></a:r></a:p></p:sld>',
    );
    pptx.file(
      'ppt/slides/slide2.xml',
      '<p:sld><a:p><a:r><a:t>Delivery</a:t></a:r></a:p><a:p><a:r><a:t>Lagos mainland only</a:t></a:r></a:p></p:sld>',
    );
    const [p] = await extractFile(
      await pptx.generateAsync({ type: 'nodebuffer' }),
      'pptx',
      'deck.pptx',
    );
    expect(p.text).toContain('## Slide 1: Opening hours');
    expect(p.text).toContain('Lagos mainland only');

    const xlsx = new JSZip();
    xlsx.file(
      'xl/workbook.xml',
      '<workbook><sheets><sheet name="Menu" sheetId="1"/></sheets></workbook>',
    );
    xlsx.file(
      'xl/sharedStrings.xml',
      '<sst><si><t>Item</t></si><si><t>Price</t></si><si><t>Moi moi</t></si></sst>',
    );
    xlsx.file(
      'xl/worksheets/sheet1.xml',
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>800</v></c></row></sheetData></worksheet>',
    );
    const docs = await extractFile(
      await xlsx.generateAsync({ type: 'nodebuffer' }),
      'xlsx',
      'menu.xlsx',
    );
    expect(docs[0]).toEqual({ title: 'menu: Menu', text: 'Item: Moi moi; Price: 800' });
  });

  it('reads DOCX headings and paragraphs', async () => {
    const docx = new JSZip();
    docx.file(
      '[Content_Types].xml',
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    );
    docx.file(
      '_rels/.rels',
      '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    );
    docx.file(
      'word/document.xml',
      '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Refund policy</w:t></w:r></w:p><w:p><w:r><w:t>Refunds within 7 days with receipt.</w:t></w:r></w:p></w:body></w:document>',
    );
    const [d] = await extractFile(
      await docx.generateAsync({ type: 'nodebuffer' }),
      'docx',
      'policy.docx',
    );
    expect(d.text).toContain('Refund policy');
    expect(d.text).toContain('Refunds within 7 days with receipt.');
  });

  it('reads a PDF text layer', async () => {
    const pdf = minimalPdf('Clinic hours: Monday to Friday 8am to 5pm');
    expect(await detectFileType(pdf, 'hours.pdf')).toBe('pdf');
    const [d] = await extractFile(pdf, 'pdf', 'hours.pdf');
    expect(d.text).toContain('Clinic hours: Monday to Friday 8am to 5pm');
  });

  it('parses YouTube links', () => {
    expect(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://vimeo.com/123')).toBeNull();
  });

  it('labels table rows only when there is a header', () => {
    expect(rowsToText(csvToRows('1,2\n3,4'))).toBe('1 | 2\n3 | 4');
  });
});

/** Build a tiny valid PDF with one text line (correct xref offsets). */
function minimalPdf(text) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

describe('chunking', () => {
  it('splits on headings, stays under the size cap and overlaps long sections', () => {
    const long = Array.from(
      { length: 60 },
      (_, i) => `Sentence number ${i} talks about our delivery zones and fees in Lagos.`,
    ).join(' ');
    const text = `## Menu\n\nJollof rice costs ₦3,500.\n\n## Delivery\n\n${long}\n\n## Hours\n\nOpen daily 9am to 10pm.`;
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.every((c) => c.content.length <= MAX_CHARS + 400)).toBe(true);
    expect(chunks.find((c) => c.content.includes('₦3,500')).heading).toBe('Menu');
    expect(chunks.at(-1).content).toContain('Open daily');
    const delivery = chunks.filter((c) => c.content.includes('Sentence number'));
    expect(delivery.length).toBeGreaterThan(1);
    expect(delivery[1].content.startsWith('…')).toBe(true);
  });
});

describe('vectors', () => {
  it('round-trips Float32 blobs and ranks with cosine + RRF', () => {
    const v = Float32Array.from([0.1, -0.5, 0.25, 1]);
    expect(Array.from(fromBlob(toBlob(v)))).toEqual(Array.from(v));
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    const fused = rrf([
      ['a', 'b', 'c'],
      ['c', 'a'],
    ]);
    const order = [...fused.entries()].sort((x, y) => y[1] - x[1]).map(([k]) => k);
    expect(order[0]).toBe('a');
  });
});

describe('robots.txt', () => {
  const robots = parseRobots(
    'User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nDisallow: /*.pdf$\nAllow: /admin/public\nSitemap: https://x.example/sm.xml',
  );
  it('applies the * group with longest-match precedence', () => {
    expect(robots.sitemaps).toEqual(['https://x.example/sm.xml']);
    expect(robotsAllows(robots, 'https://x.example/menu')).toBe(true);
    expect(robotsAllows(robots, 'https://x.example/admin/settings')).toBe(false);
    expect(robotsAllows(robots, 'https://x.example/admin/public/page')).toBe(true);
    expect(robotsAllows(robots, 'https://x.example/files/menu.pdf')).toBe(false);
  });
});

describe('text helpers', () => {
  it('builds safe FULLTEXT queries', () => {
    expect(fulltextQuery('+delivery -"lekki" (fee)*')).toBe('delivery lekki fee');
  });
  it('stems and drops stopwords', () => {
    expect(terms('Do you deliver to Yaba?')).toEqual(['deliver', 'yaba']);
    expect(terms('opening hours')).toEqual(['open', 'hour']);
  });
  it('redacts PII', () => {
    expect(
      redactPII('Call me on +234 803 123 4567 or mail ada@x.com, card 4111 1111 1111 1111'),
    ).toBe('Call me on [phone] or mail [email], card [card]');
  });
  it('suggests FAQs heuristically from content', () => {
    const faqs = heuristicFaqs([
      {
        content:
          'We deliver to Yaba and Surulere for ₦1,500. Our opening hours are 9am to 10pm every day.',
      },
    ]);
    expect(faqs.map((f) => f.question)).toEqual(
      expect.arrayContaining([
        'Do you offer delivery, and how much does it cost?',
        'What are your opening hours?',
      ]),
    );
  });
});
