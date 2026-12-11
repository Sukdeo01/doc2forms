const NOISE_PATTERNS = [
  /^(?:Root Entry|WordDocument|1Table|0Table|Data|SummaryInformation|DocumentSummaryInformation|CompObj|ObjectPool|MsoDataStore)$/i,
  /^(?:Microsoft (?:Office )?Word|Normal(?:\.dotm?)?|Heading \d|Default Paragraph Font|Table Normal|No List)$/i,
  /^(?:Times New Roman|Calibri|Cambria|Arial|Helvetica|Courier New|Symbol|Wingdings|Tahoma|Verdana|Segoe UI)$/i,
  /^(?:HYPERLINK|PAGEREF|TOC|MERGEFORMAT|REF|SEQ|FORMCHECKBOX|FORMTEXT)\b/,
  /^[\s_\-|=~*#]+$/
];

function isPrintableCharCode(code) {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return true;
  if (code >= 0x20 && code <= 0x7e) return true;
  if (code >= 0x2010 && code <= 0x203a) return true; // smart quotes, dashes, bullets
  if (code === 0x2022 || code === 0x25cb || code === 0x25cf || code === 0x2610 || code === 0x2611 || code === 0x2612) {
    return true;
  }
  if (code >= 0x00a0 && code <= 0x00ff) return true;
  return false;
}

function extractUtf16Runs(bytes) {
  const runs = [];
  let current = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    if (isPrintableCharCode(code)) {
      current.push(code === 0x0d ? '\n' : String.fromCharCode(code));
    } else {
      if (current.length >= 6) {
        runs.push(current.join(''));
      }
      current = [];
    }
  }
  if (current.length >= 6) runs.push(current.join(''));
  return runs;
}

function extractAsciiRuns(bytes) {
  const runs = [];
  let current = [];
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b <= 0x7e)) {
      current.push(b === 0x0d ? '\n' : String.fromCharCode(b));
    } else {
      if (current.length >= 8) {
        runs.push(current.join(''));
      }
      current = [];
    }
  }
  if (current.length >= 8) runs.push(current.join(''));
  return runs;
}

function cleanExtractedRuns(runs) {
  const lines = [];
  for (const run of runs) {
    const split = run.split(/\n+/);
    for (const raw of split) {
      const line = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').replace(/\s{2,}/g, ' ').trim();
      if (line.length < 2) continue;
      if (NOISE_PATTERNS.some((re) => re.test(line))) continue;
      // Skip lines dominated by non-alphanumeric binary garbage
      const alphaCount = (line.match(/[a-zA-Z0-9]/g) || []).length;
      if (alphaCount < Math.max(2, line.length * 0.25)) continue;
      lines.push(line);
    }
  }
  return lines.join('\n').trim();
}

export async function extractLegacyDocText(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 64) {
    throw new Error('The .doc file appears to be empty or corrupted.');
  }

  // Try both UTF-16LE and ASCII runs; Word 97-2003 can store text in either encoding.
  const utf16Text = cleanExtractedRuns(extractUtf16Runs(bytes));
  const asciiText = cleanExtractedRuns(extractAsciiRuns(bytes));

  const best = utf16Text.length >= asciiText.length * 0.7 ? utf16Text : asciiText;
  if (!best || best.length < 15) {
    throw new Error(
      'Could not cleanly extract text from this legacy .doc file. Connect Google Drive (to auto-convert .doc) or save it as .docx / .pdf.'
    );
  }
  return best;
}
