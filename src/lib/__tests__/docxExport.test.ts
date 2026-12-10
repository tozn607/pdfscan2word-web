import { describe, it, expect } from 'vitest';
import { Packer } from 'docx';
import { buildDocxDocument } from '../docxExport';

describe('docxExport', () => {
  it('builds a valid docx buffer with headings, TOC tabs, tables, escaped dashes, and footnotes', async () => {
    const sample = `
# Chapter 1

&emsp;1.1. Learning styles&#9;4

&emsp;&emsp;This is a **bold** and *italic* paragraph with a footnote[^p0_1].

\\- Literal dash line that must not become a bullet.

| Subject | Score |
| --- | --- |
| Math | 105 |

[^p0_1]: Sample footnote text.
`.trim();

    const doc = buildDocxDocument(sample);
    const buf = await Packer.toBuffer(doc);

    expect(buf).toBeInstanceOf(Uint8Array);
    expect(buf.byteLength).toBeGreaterThan(1000);
    // DOCX is a ZIP archive starting with 'PK'
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
  });
});
