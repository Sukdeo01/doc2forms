const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

function readUint16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32LE(bytes, offset) {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  ) >>> 0;
}

async function inflateRaw(compressed) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is not supported in this browser.');
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function unzipEntries(arrayBuffer, wantedNames) {
  const bytes = new Uint8Array(arrayBuffer);
  const wanted = wantedNames ? new Set(wantedNames) : null;
  const decoder = new TextDecoder('utf-8');

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (readUint32LE(bytes, i) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid DOCX file: ZIP directory not found.');
  }

  const totalEntries = readUint16LE(bytes, eocdOffset + 10);
  const cdOffset = readUint32LE(bytes, eocdOffset + 16);

  const files = new Map();
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries && ptr + 46 <= bytes.length; i++) {
    if (readUint32LE(bytes, ptr) !== CD_SIG) break;

    const method = readUint16LE(bytes, ptr + 10);
    const compressedSize = readUint32LE(bytes, ptr + 20);
    const nameLen = readUint16LE(bytes, ptr + 28);
    const extraLen = readUint16LE(bytes, ptr + 30);
    const commentLen = readUint16LE(bytes, ptr + 32);
    const localHeaderOffset = readUint32LE(bytes, ptr + 42);

    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    ptr += 46 + nameLen + extraLen + commentLen;

    if (wanted && !wanted.has(name)) continue;

    if (readUint32LE(bytes, localHeaderOffset) !== LFH_SIG) continue;
    const lfNameLen = readUint16LE(bytes, localHeaderOffset + 26);
    const lfExtraLen = readUint16LE(bytes, localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfNameLen + lfExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compressedSize);

    let outBytes;
    if (method === 0) {
      outBytes = rawSlice;
    } else if (method === 8) {
      outBytes = await inflateRaw(rawSlice);
    } else {
      continue;
    }
    files.set(name, outBytes);
  }

  return files;
}

function getAttr(el, attrName) {
  return (
    el.getAttribute(`w:${attrName}`) ||
    el.getAttribute(attrName) ||
    ''
  );
}

function parseNumberingXml(xmlText) {
  const abstractMap = new Map(); // abstractNumId -> Map(ilvl -> { numFmt, start })
  const numMap = new Map(); // numId -> abstractNumId

  if (!xmlText) return { abstractMap, numMap };

  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');

  const abstractNodes = doc.getElementsByTagName('*');
  for (const node of abstractNodes) {
    if (node.localName === 'abstractNum') {
      const absId = getAttr(node, 'abstractNumId');
      const levels = new Map();
      for (const child of node.children) {
        if (child.localName === 'lvl') {
          const ilvl = getAttr(child, 'ilvl') || '0';
          let numFmt = 'bullet';
          let start = 1;
          for (const sub of child.children) {
            if (sub.localName === 'numFmt') numFmt = getAttr(sub, 'val') || 'bullet';
            if (sub.localName === 'start') start = parseInt(getAttr(sub, 'val'), 10) || 1;
          }
          levels.set(ilvl, { numFmt, start });
        }
      }
      if (absId) abstractMap.set(absId, levels);
    } else if (node.localName === 'num') {
      const numId = getAttr(node, 'numId');
      for (const child of node.children) {
        if (child.localName === 'abstractNumId') {
          const absId = getAttr(child, 'val');
          if (numId && absId) numMap.set(numId, absId);
        }
      }
    }
  }

  return { abstractMap, numMap };
}

function formatListNumber(numFmt, index) {
  if (numFmt === 'bullet' || numFmt === 'none') return '- ';
  if (numFmt === 'upperLetter') {
    const code = 65 + ((index - 1) % 26);
    return `${String.fromCharCode(code)}. `;
  }
  if (numFmt === 'lowerLetter') {
    const code = 97 + ((index - 1) % 26);
    return `${String.fromCharCode(code)}) `;
  }
  if (numFmt === 'upperRoman') {
    return `${toRoman(index)}. `;
  }
  if (numFmt === 'lowerRoman') {
    return `${toRoman(index).toLowerCase()}. `;
  }
  return `${index}. `;
}

function toRoman(num) {
  const vals = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let n = Math.max(1, num);
  let out = '';
  for (const [v, sym] of vals) {
    while (n >= v) {
      out += sym;
      n -= v;
    }
  }
  return out;
}

function extractParagraphText(pNode) {
  let buf = '';
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const name = child.localName;
      if (name === 'pPr' || name === 'rPr' || name === 'sectPr') continue;
      if (name === 't' || name === 'delText') {
        buf += child.textContent || '';
      } else if (name === 'tab') {
        buf += '\t';
      } else if (name === 'br' || name === 'cr') {
        buf += '\n';
      } else if (name === 'checkbox') {
        // Word w14:checkbox
        let checked = false;
        for (const sub of child.children) {
          if (sub.localName === 'checked') {
            const val = getAttr(sub, 'val') || sub.getAttribute('w14:val');
            checked = val === '1' || val === 'true';
          }
        }
        buf += checked ? '[x] ' : '[ ] ';
      } else {
        walk(child);
      }
    }
  };
  walk(pNode);
  return buf.replace(/\u00a0/g, ' ').trimEnd();
}

function getParagraphListInfo(pNode) {
  for (const child of pNode.children) {
    if (child.localName === 'pPr') {
      for (const sub of child.children) {
        if (sub.localName === 'numPr') {
          let numId = '';
          let ilvl = '0';
          for (const n of sub.children) {
            if (n.localName === 'numId') numId = getAttr(n, 'val');
            if (n.localName === 'ilvl') ilvl = getAttr(n, 'val') || '0';
          }
          if (numId && numId !== '0') return { numId, ilvl };
        }
      }
    }
  }
  return null;
}

export async function extractDocxText(arrayBuffer) {
  const entries = await unzipEntries(arrayBuffer, ['word/document.xml', 'word/numbering.xml']);
  const docBytes = entries.get('word/document.xml');
  if (!docBytes) {
    throw new Error('Could not find word/document.xml inside this DOCX file.');
  }

  const decoder = new TextDecoder('utf-8');
  const docXml = decoder.decode(docBytes);
  const numXml = entries.has('word/numbering.xml') ? decoder.decode(entries.get('word/numbering.xml')) : '';
  const { abstractMap, numMap } = parseNumberingXml(numXml);

  const parser = new DOMParser();
  const doc = parser.parseFromString(docXml, 'application/xml');

  const body = Array.from(doc.documentElement.children).find((el) => el.localName === 'body') || doc.documentElement;
  const counters = new Map(); // `${numId}:${ilvl}` -> current index
  const lines = [];

  const handleParagraph = (pNode) => {
    const rawText = extractParagraphText(pNode).trim();
    if (!rawText) {
      lines.push('');
      return;
    }

    const listInfo = getParagraphListInfo(pNode);
    if (listInfo) {
      const absId = numMap.get(listInfo.numId);
      const lvlCfg = abstractMap.get(absId)?.get(listInfo.ilvl) || { numFmt: 'decimal', start: 1 };
      const key = `${listInfo.numId}:${listInfo.ilvl}`;
      const nextVal = counters.has(key) ? counters.get(key) + 1 : lvlCfg.start;
      counters.set(key, nextVal);

      // Reset deeper levels for same numId
      const curLvl = parseInt(listInfo.ilvl, 10) || 0;
      for (const k of counters.keys()) {
        if (k.startsWith(`${listInfo.numId}:`)) {
          const otherLvl = parseInt(k.split(':')[1], 10) || 0;
          if (otherLvl > curLvl) counters.delete(k);
        }
      }

      const prefix = formatListNumber(lvlCfg.numFmt, nextVal);
      lines.push(`${prefix}${rawText}`);
    } else {
      lines.push(rawText);
    }
  };

  for (const child of body.children) {
    if (child.localName === 'p') {
      handleParagraph(child);
    } else if (child.localName === 'tbl') {
      for (const row of child.children) {
        if (row.localName !== 'tr') continue;
        const cellTexts = [];
        for (const cell of row.children) {
          if (cell.localName !== 'tc') continue;
          const cellLines = [];
          for (const cellChild of cell.children) {
            if (cellChild.localName === 'p') {
              const t = extractParagraphText(cellChild).trim();
              if (t) cellLines.push(t);
            }
          }
          if (cellLines.length) cellTexts.push(cellLines.join('\n'));
        }
        if (cellTexts.length === 1) {
          lines.push(cellTexts[0]);
        } else if (cellTexts.length > 1) {
          lines.push(cellTexts.join(' | '));
        }
      }
      lines.push('');
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
