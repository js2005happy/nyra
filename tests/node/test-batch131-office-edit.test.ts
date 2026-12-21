// 第 131 批守卫：改现有 DOCX/XLSX 最小闭环（本地构造假文件）。
// 覆盖：zip 读取（stored/deflate/CRC/穿越）、结构读取（段落/表/单元格
// 含 sharedStrings 与公式缓存）、DOCX 定点替换（含跨 run 明示失败）、
// XLSX 改值/新增格/新行/公式丢弃明示、另存不覆盖原件+重读复核。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { buildOffice, createZip } from "../../src/office.ts";
import {
  editDocxBuffer,
  editOfficeFile,
  editXlsxBuffer,
  inspectOfficeBuffer,
  readZipEntries,
} from "../../src/officeEdit.ts";

function fakeDocx(): Buffer {
  return buildOffice({
    format: "docx",
    title: "季度总结",
    blocks: [
      { kind: "heading", level: 1, text: "概览", source: "证据A" },
      { kind: "paragraph", text: "收入 100 万元，负责人张三。", source: "证据A" },
      { kind: "paragraph", text: "张三下周汇报。", source: "证据A" },
    ],
  }).buffer;
}

function fakeXlsx(): Buffer {
  return buildOffice({
    format: "xlsx",
    title: "销售表",
    sheets: [{
      name: "销售",
      headers: [{ value: "产品" }, { value: "金额" }],
      rows: [
        [{ value: "A" }, { value: 1000, source: "财报" }],
        [{ value: "合计" }, { value: 1000, formula: "SUM(B2:B2)", source: "财报" }],
      ],
    }],
  }).buffer;
}

/** 手工拼一个 deflate 条目的 zip（createZip 只写 stored）。 */
function deflatedZip(name: string, data: Buffer): Buffer {
  const comp = deflateRawSync(data);
  const nameBuf = Buffer.from(name, "utf-8");
  // CRC 用与实现同算法的独立小表计算。
  const table: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  let crc = 0xffffffff;
  for (const b of data) crc = (table[(crc ^ b) & 0xff] as number) ^ (crc >>> 8);
  crc = (crc ^ 0xffffffff) >>> 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(comp.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(comp.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const cdOffset = local.length + nameBuf.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, comp, central, nameBuf, eocd]);
}

describe("第131批 改现有 DOCX/XLSX", () => {
  test("zip 读取：stored/deflate 都能读，CRC 损坏与穿越条目拒绝", () => {
    const stored = readZipEntries(createZip([{ name: "a.txt", data: "你好" }]));
    expect(stored[0]?.data.toString("utf-8")).toBe("你好");
    const deflated = readZipEntries(deflatedZip("b.txt", Buffer.from("压缩内容".repeat(50))));
    expect(deflated[0]?.data.toString("utf-8")).toBe("压缩内容".repeat(50));
    const corrupt = Buffer.from(createZip([{ name: "a.txt", data: "你好" }]));
    corrupt[35] = (corrupt[35] as number) ^ 0xff;
    expect(() => readZipEntries(corrupt)).toThrow("CRC");
    expect(() => readZipEntries(createZip([{ name: "../evil.txt", data: "x" }]))).toThrow("不安全");
    expect(() => readZipEntries(Buffer.from("not a zip at all........"))).toThrow("zip");
  });

  test("结构读取：DOCX 段落、XLSX 表与单元格（含公式缓存）", () => {
    const doc = inspectOfficeBuffer(fakeDocx());
    expect(doc.format).toBe("docx");
    expect(doc.paragraphs.join("\n")).toContain("收入 100 万元，负责人张三。");
    const book = inspectOfficeBuffer(fakeXlsx());
    expect(book.format).toBe("xlsx");
    expect(book.sheets[0]?.name).toBe("销售");
    const cells = new Map((book.sheets[0]?.cells ?? []).map((c) => [c.ref, c]));
    expect(cells.get("A1")?.value).toBe("产品");
    expect(cells.get("B2")?.value).toBe(1000);
    expect(cells.get("B3")?.formula).toBe("SUM(B2:B2)");
    expect(cells.get("B3")?.value).toBe(1000);
  });

  test("XLSX sharedStrings 读取（外部文件常见形态）", () => {
    const buf = createZip([
      { name: "xl/workbook.xml", data: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="表一" sheetId="1" r:id="rId1"/></sheets></workbook>` },
      { name: "xl/_rels/workbook.xml.rels", data: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
      { name: "xl/sharedStrings.xml", data: `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>共享文本</t></si></sst>` },
      { name: "xl/worksheets/sheet1.xml", data: `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>` },
    ]);
    const view = inspectOfficeBuffer(buf);
    expect(view.sheets[0]?.cells.find((c) => c.ref === "A1")?.value).toBe("共享文本");
    expect(view.sheets[0]?.cells.find((c) => c.ref === "B1")?.value).toBe(42);
  });

  test("DOCX 定点替换：命中计数、其余部件原样、跨 run 明示失败", () => {
    const src = fakeDocx();
    const before = new Map(readZipEntries(src).map((e) => [e.name, e.data]));
    const { buffer, applied } = editDocxBuffer(src, [{ find: "张三", replace: "李四" }]);
    expect(applied[0]?.count).toBe(2);
    const view = inspectOfficeBuffer(buffer);
    expect(view.paragraphs.join("\n")).toContain("负责人李四");
    expect(view.paragraphs.join("\n")).not.toContain("张三");
    for (const e of readZipEntries(buffer)) {
      if (e.name !== "word/document.xml") expect(e.data.equals(before.get(e.name) as Buffer)).toBe(true);
    }
    expect(() => editDocxBuffer(src, [{ find: "不存在的人", replace: "x" }])).toThrow("找不到");
    // 跨 run 拆分：段落文本拼起来有「张三」，单个 w:t 里没有 → 明示失败。
    const split = createZip([{
      name: "word/document.xml",
      data: `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>张</w:t></w:r><w:r><w:t>三</w:t></w:r></w:p></w:body></w:document>`,
    }]);
    expect(inspectOfficeBuffer(split).paragraphs[0]).toBe("张三");
    // 第 166 批起段落内跨 run 可替换（旧口径为明示失败）。
    const splitOut = editDocxBuffer(split, [{ find: "张三", replace: "李四" }]);
    expect(splitOut.applied[0]?.count).toBe(1);
    expect(inspectOfficeBuffer(splitOut.buffer).paragraphs[0]).toBe("李四");
  });

  test("XLSX 改值/新增格/新行/公式丢弃明示/表不存在报错", () => {
    const src = fakeXlsx();
    const { buffer, applied } = editXlsxBuffer(src, [
      { sheet: "销售", cell: "B2", value: 2500 },
      { sheet: "销售", cell: "C2", value: "已核对" },
      { sheet: "销售", cell: "A5", value: "备注行" },
      { sheet: "销售", cell: "B3", value: 2500 },
    ]);
    const view = inspectOfficeBuffer(buffer);
    const cells = new Map((view.sheets[0]?.cells ?? []).map((c) => [c.ref, c]));
    expect(cells.get("B2")?.value).toBe(2500);
    expect(cells.get("C2")?.value).toBe("已核对");
    expect(cells.get("A5")?.value).toBe("备注行");
    expect(cells.get("B3")?.value).toBe(2500);
    expect(cells.get("B3")?.formula).toBeUndefined();
    expect(applied.find((a) => a.detail.includes("B3"))?.droppedFormula).toBe(true);
    expect(applied.find((a) => a.detail.includes("B2"))?.droppedFormula).toBeUndefined();
    expect(() => editXlsxBuffer(src, [{ sheet: "没有", cell: "A1", value: 1 }])).toThrow("没有表");
    expect(() => editXlsxBuffer(src, [{ sheet: "销售", cell: "2B", value: 1 }])).toThrow("不合法");
  });

  test("另存新版：不覆盖原件、目标已存在拒绝、重读复核通过、0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra-office-edit-"));
    const inPath = join(dir, "报告.docx");
    const outPath = join(dir, "报告-新版.docx");
    writeFileSync(inPath, fakeDocx());
    const beforeBytes = readFileSync(inPath);
    const result = editOfficeFile(inPath, outPath, {
      kind: "docx-replace",
      replaces: [{ find: "张三", replace: "李四" }],
    });
    expect(result.verified).toBe(true);
    expect(readFileSync(inPath).equals(beforeBytes)).toBe(true);
    expect(inspectOfficeBuffer(readFileSync(outPath)).paragraphs.join("\n")).toContain("李四");
    if (process.platform !== "win32") expect(statSync(outPath).mode & 0o777).toBe(0o600); // Windows 无 POSIX 权限位（mode 恒 0o666）
    expect(() => editOfficeFile(inPath, inPath, { kind: "docx-replace", replaces: [{ find: "a", replace: "b" }] }))
      .toThrow("不覆盖原件");
    expect(() => editOfficeFile(inPath, outPath, { kind: "docx-replace", replaces: [{ find: "a", replace: "b" }] }))
      .toThrow("已存在");
    // XLSX 文件级闭环同样复核。
    const xIn = join(dir, "表.xlsx");
    const xOut = join(dir, "表-新版.xlsx");
    writeFileSync(xIn, fakeXlsx());
    const xResult = editOfficeFile(xIn, xOut, {
      kind: "xlsx-cells",
      edits: [{ sheet: "销售", cell: "B2", value: 3000 }],
    });
    expect(xResult.verified).toBe(true);
    expect(xResult.format).toBe("xlsx");
  });
});
