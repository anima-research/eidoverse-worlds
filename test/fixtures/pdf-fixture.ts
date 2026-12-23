// A real PDF for tests: `pages` of Helvetica lines (or, as a string, a page's own drawing: /F1 Helvetica, /F2 Chinese in UCS-2, /F3 whose letter A
// means `wordy` letters), uncompressed; `turned`: its pages are shown a quarter round; `lost`: a page (from 1) whose object is missing; `locked`: with an owner's and a user's password nobody has.
// Pure bytes (ASCII text only), no deps, no side effects on import.
export const pdfInk = (lines: string[], { x = 36, y = 588, size = 14, lead = 18 } = {}) => `BT /F1 ${size} Tf ${lead} TL ${x} ${y} Td ${lines.map((l) => `(${l.replace(/[\\()]/g, "\\$&")}) Tj T*`).join(" ")} ET`;
export function pdfBytes(pages: (string[] | string)[], { title = "", size = [432, 648], locked = false, turned = false, wordy = 1, lost = 0 } = {}): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, "\\$&"), stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`, own = 6;
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <41> <${"0061".repeat(wordy)}> endbfchar endcmap end end`;
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${i + 1 === lost ? 9999 : own + 1 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /SimSun /Encoding /UniGB-UCS2-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /SimSun /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 2 >> /DW 1000 /FontDescriptor << /Type /FontDescriptor /FontName /SimSun /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 859 /Descent -140 /CapHeight 800 /StemV 80 >> >>] >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>", stream(cmap)];
  pages.forEach((lines, i) => {
    const ink = typeof lines === "string" ? lines : pdfInk(lines, { y: size[1] - 60 });
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${size.join(" ")}]${turned ? " /Rotate 90" : ""} /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${own + 2 + i * 2} 0 R >>`, stream(ink));
  });
  let trailer = "/Root 1 0 R";
  if (title) { objs.push(`<< /Title (${esc(title)}) >>`); trailer += ` /Info ${objs.length} 0 R`; }
  if (locked) { objs.push(`<< /Filter /Standard /V 1 /R 2 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> /P -4 >>`); trailer += ` /Encrypt ${objs.length} 0 R /ID [<${"00".repeat(16)}> <${"00".repeat(16)}>]`; }
  let out = "%PDF-1.4\n"; const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
