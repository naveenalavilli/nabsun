export function parseDelimited(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = '',
    quoted = false,
    closed = false;
  const pushCell = () => {
    if (cell.length > 32768) throw Error('A cell exceeds 32768 characters.');
    row.push(cell);
    cell = '';
    closed = false;
    if (row.length > 200) throw Error('More than 200 columns.');
  };
  const pushRow = () => {
    pushCell();
    if (row.some((value) => value !== '')) rows.push(row);
    row = [];
    if (rows.length > 5001) throw Error('More than 5000 data rows.');
  };
  for (let index = 0; index < text.length; index++) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += ch;
      continue;
    }
    if (ch === '"' && !cell && !closed) {
      quoted = true;
      continue;
    }
    if (ch === delimiter) {
      pushCell();
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[index + 1] === '\n') index++;
      pushRow();
      continue;
    }
    if (closed && ch.trim())
      throw Error('Unexpected characters after a quoted cell.');
    cell += ch;
  }
  if (quoted) throw Error('Unclosed quoted cell.');
  if (cell || row.length || closed) pushRow();
  return rows;
}
