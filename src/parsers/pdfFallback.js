async function inflateBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  for (const format of ['deflate', 'deflate-raw']) {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    } catch {
      // try next format
    }
  }
  return null;
}

function decodePdfLiteralString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') { out += '\n'; i++; }
      else if (next === 'r') { out += '\r'; i++; }
      else if (next === 't') { out += '\t'; i++; }
      else if (next === 'b') { out += '\b'; i++; }
      else if (next === 'f') { out += '\f'; i++; }
      else if (next === '(' || next === ')' || next === '\\') { out += next; i++; }
      else if (/[0-7]/.test(next)) {
        const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
        out += String.fromCharCode(parseInt(oct, 8));
        i += oct.length;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function parseToUnicodeCMap(text, cmap) {
  const bfcharBlocks = text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const block of bfcharBlocks) {
    const pairs = block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const pair of pairs) {
      const src = pair[1].toUpperCase();
      const dstHex = pair[2];
      let str = '';
      for (let i = 0; i < dstHex.length; i += 4) {
        str += String.fromCharCode(parseInt(dstHex.slice(i, i + 4), 16));
      }
      cmap.set(src, str);
    }
  }

  const bfrangeBlocks = text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const block of bfrangeBlocks) {
    const ranges = block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const r of ranges) {
      const start = parseInt(r[1], 16);
      const end = parseInt(r[2], 16);
      let dst = parseInt(r[3], 16);
      const padLen = r[1].length;
      for (let code = start; code <= end && code - start < 512; code++) {
        cmap.set(code.toString(16).toUpperCase().padStart(padLen, '0'), String.fromCharCode(dst++));
      }
    }
  }
}

function decodeHexString(hex, cmap) {
  const clean = hex.replace(/\s+/g, '').toUpperCase();
  if (cmap.size > 0) {
    let out = '';
    const step = clean.length % 4 === 0 ? 4 : 2;
    for (let i = 0; i < clean.length; i += step) {
      const key = clean.slice(i, i + step);
      if (cmap.has(key)) {
        out += cmap.get(key);
      } else {
        const code = parseInt(key, 16);
        if (code >= 32 && code <= 126) out += String.fromCharCode(code);
      }
    }
    if (out.trim()) return out;
  }

  let ascii = '';
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 32 && code <= 126) ascii += String.fromCharCode(code);
  }
  return ascii;
}

function extractTextFromContentStream(content, cmap) {
  const lines = [];
  const btBlocks = content.matchAll(/BT([\s\S]*?)ET/g);
  for (const block of btBlocks) {
    const body = block[1];
    let currentLine = '';

    // Tokenize literal strings, hex strings, TJ arrays, and positioning operators
    const tokenRe = /\(((?:\\.|[^\\()])*)\)\s*(?:Tj|'|")|<([0-9a-fA-F\s]+)>\s*(?:Tj|'|")|\[((?:\\.|[^\[\]])*)\]\s*TJ|\b(?:T\*|Td|TD|Tm)\b/g;
    for (const m of body.matchAll(tokenRe)) {
      if (m[1] !== undefined) {
        currentLine += decodePdfLiteralString(m[1]);
      } else if (m[2] !== undefined) {
        currentLine += decodeHexString(m[2], cmap);
      } else if (m[3] !== undefined) {
        const arr = m[3];
        const parts = arr.matchAll(/\(((?:\\.|[^\\()])*)\)|<([0-9a-fA-F\s]+)>|(-?\d+(?:\.\d+)?)/g);
        for (const p of parts) {
          if (p[1] !== undefined) currentLine += decodePdfLiteralString(p[1]);
          else if (p[2] !== undefined) currentLine += decodeHexString(p[2], cmap);
          else if (p[3] !== undefined && Number(p[3]) < -180) currentLine += ' ';
        }
      } else {
        // Positioning op -> line break candidate
        if (currentLine.trim()) {
          lines.push(currentLine.trim());
          currentLine = '';
        }
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
  }
  return lines;
}

export async function extractPdfTextFallback(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const cmap = new Map();
  const decodedStreams = [];

  const streamRe = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)endstream/g;
  for (const m of latin1.matchAll(streamRe)) {
    const dict = m[1];
    const startIdx = m.index + m[0].indexOf('stream') + 6;
    const nlOffset = latin1[startIdx] === '\r' && latin1[startIdx + 1] === '\n' ? 2 : 1;
    const bodyStart = startIdx + nlOffset;
    const endMarker = latin1.indexOf('endstream', bodyStart);
    if (endMarker < 0) continue;

    let slice = bytes.subarray(bodyStart, endMarker);
    // Trim trailing CR/LF before endstream
    while (slice.length > 0 && (slice[slice.length - 1] === 0x0a || slice[slice.length - 1] === 0x0d)) {
      slice = slice.subarray(0, slice.length - 1);
    }

    let textStream = '';
    if (/\/FlateDecode/.test(dict)) {
      const inflated = await inflateBytes(slice);
      if (inflated) {
        textStream = new TextDecoder('latin1').decode(inflated);
      }
    } else if (!/\/DCTDecode|\/JPXDecode/.test(dict)) {
      textStream = new TextDecoder('latin1').decode(slice);
    }

    if (textStream) {
      if (textStream.includes('beginbfchar') || textStream.includes('beginbfrange')) {
        parseToUnicodeCMap(textStream, cmap);
      }
      decodedStreams.push(textStream);
    }
  }

  // Also parse any uncompressed BT..ET directly outside streams (rare synthetic PDFs)
  const allLines = [];
  for (const streamText of decodedStreams) {
    allLines.push(...extractTextFromContentStream(streamText, cmap));
  }
  if (allLines.length === 0) {
    allLines.push(...extractTextFromContentStream(latin1, cmap));
  }

  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  const pageCount = pageMatches ? pageMatches.length : 1;
  const text = allLines.join('\n').trim();

  return {
    text,
    pageCount,
    isLikelyScanned: pageCount > 0 && text.replace(/\s+/g, '').length < 40
  };
}
