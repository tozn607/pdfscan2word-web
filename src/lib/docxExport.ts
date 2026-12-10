import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  LeaderType,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TabStopType,
  TextRun,
  WidthType,
  convertMillimetersToTwip,
} from 'docx';

const HEADING_MAP: Record<number, (typeof HeadingLevel)[keyof typeof HeadingLevel]> = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
  5: HeadingLevel.HEADING_5,
  6: HeadingLevel.HEADING_6,
};

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&emsp;/g, '\u2003')
    .replace(/&ensp;/g, '\u2002')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#9;/g, '\t')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\\-/g, '-');
}

function parseInlineRuns(rawText: string): TextRun[] {
  const text = decodeHtmlEntities(rawText);
  const runs: TextRun[] = [];
  const tokenRegex = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[\^[^\]]+\])/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      runs.push(new TextRun(text.slice(lastIndex, match.index)));
    }
    const token = match[0];
    if (token.startsWith('***') && token.endsWith('***')) {
      runs.push(new TextRun({ text: token.slice(3, -3), bold: true, italics: true }));
    } else if (token.startsWith('**') && token.endsWith('**')) {
      runs.push(new TextRun({ text: token.slice(2, -2), bold: true }));
    } else if (token.startsWith('*') && token.endsWith('*')) {
      runs.push(new TextRun({ text: token.slice(1, -1), italics: true }));
    } else if (token.startsWith('`') && token.endsWith('`')) {
      runs.push(new TextRun({ text: token.slice(1, -1), font: 'Courier New' }));
    } else if (token.startsWith('[^') && token.endsWith(']')) {
      const label = token.slice(2, -1);
      runs.push(new TextRun({ text: `[${label}]`, superScript: true }));
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    runs.push(new TextRun(text.slice(lastIndex)));
  }

  if (runs.length === 0) {
    runs.push(new TextRun(''));
  }
  return runs;
}

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length >= 2;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!isTableRowLine(trimmed)) return false;
  const cells = trimmed
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function splitTableCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((c) => c.trim());
}

function buildTable(rows: string[][]): Table {
  const colCount = Math.max(...rows.map((r) => r.length), 1);
  const borderSpec = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: '000000',
  };

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: {
      top: borderSpec,
      bottom: borderSpec,
      left: borderSpec,
      right: borderSpec,
      insideHorizontal: borderSpec,
      insideVertical: borderSpec,
    },
    rows: rows.map((row, rowIdx) => {
      const padded = [...row];
      while (padded.length < colCount) padded.push('');
      return new TableRow({
        tableHeader: rowIdx === 0,
        children: padded.map(
          (cellText) =>
            new TableCell({
              children: [
                new Paragraph({
                  children: parseInlineRuns(cellText),
                }),
              ],
            })
        ),
      });
    }),
  });
}

export function buildDocxDocument(markdown: string): Document {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const rawLines = normalized.split('\n');

  const footnotes: Array<{ id: string; text: string }> = [];
  const bodyLines: string[] = [];

  for (const line of rawLines) {
    const fnMatch = line.match(/^\[\^([^\]]+)\]:\s*(.+)$/);
    if (fnMatch) {
      footnotes.push({ id: fnMatch[1], text: fnMatch[2].trim() });
    } else {
      bodyLines.push(line);
    }
  }

  const children: Array<Paragraph | Table> = [];
  let i = 0;

  while (i < bodyLines.length) {
    const line = bodyLines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Markdown Table
    if (isTableRowLine(trimmed)) {
      const tableRows: string[][] = [];
      while (i < bodyLines.length && isTableRowLine(bodyLines[i].trim())) {
        const cur = bodyLines[i].trim();
        if (!isTableSeparatorLine(cur)) {
          tableRows.push(splitTableCells(cur));
        }
        i++;
      }
      if (tableRows.length > 0) {
        children.push(buildTable(tableRows));
      }
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      children.push(
        new Paragraph({
          heading: HEADING_MAP[level] ?? HeadingLevel.HEADING_1,
          children: parseInlineRuns(headingMatch[2]),
          spacing: { before: 160, after: 80 },
        })
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteText = trimmed.replace(/^>\s?/, '');
      children.push(
        new Paragraph({
          indent: { left: convertMillimetersToTwip(10) },
          children: parseInlineRuns(quoteText),
          spacing: { after: 100 },
        })
      );
      i++;
      continue;
    }

    // TOC line with tab (&#9; or \t)
    const decodedForTabCheck = line.replace(/&#9;/g, '\t');
    if (decodedForTabCheck.includes('\t')) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.LEFT,
          spacing: { before: 0, after: 0 },
          tabStops: [
            {
              type: TabStopType.RIGHT,
              position: convertMillimetersToTwip(160),
              leader: LeaderType.DOT,
            },
          ],
          children: parseInlineRuns(line),
        })
      );
      i++;
      continue;
    }

    // Unordered list (unescaped "- " or "* ")
    if (/^[-*]\s+/.test(trimmed)) {
      children.push(
        new Paragraph({
          bullet: { level: 0 },
          children: parseInlineRuns(trimmed.replace(/^[-*]\s+/, '')),
          spacing: { after: 60 },
        })
      );
      i++;
      continue;
    }

    // Standard paragraph (including escaped "\- " lines)
    children.push(
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        children: parseInlineRuns(line),
        spacing: { after: 120 },
      })
    );
    i++;
  }

  // Append collected footnotes at the end of the document
  if (footnotes.length > 0) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_3,
        children: [new TextRun({ text: 'Footnotes', bold: true })],
        spacing: { before: 240, after: 100 },
      })
    );
    for (const fn of footnotes) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.LEFT,
          spacing: { after: 60 },
          children: [
            new TextRun({ text: `[${fn.id}] `, bold: true, superScript: true }),
            ...parseInlineRuns(fn.text),
          ],
        })
      );
    }
  }

  return new Document({
    sections: [
      {
        properties: {},
        children,
      },
    ],
  });
}

export async function markdownToDocxBlob(markdown: string): Promise<Blob> {
  const doc = buildDocxDocument(markdown);
  return Packer.toBlob(doc);
}
