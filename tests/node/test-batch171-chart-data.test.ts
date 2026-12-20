// 第 171 批守卫：图表缓存数据读取与定点改（本地构造假文件）。
// 只改 c:v 缓存，不改数据源引用与嵌入工作簿；点位/系列不存在明示报错。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZip } from "../../src/office.ts";
import { editChartBuffer, editOfficeFile, inspectOfficeBuffer, readZipEntries } from "../../src/officeEdit.ts";

const CHART = `<?xml version="1.0"?><c:chartSpace xmlns:c="x"><c:chart><c:plotArea><c:barChart>` +
  `<c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>销量</c:v></c:pt></c:strCache></c:strRef></c:tx>` +
  `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>一月</c:v></c:pt><c:pt idx="2"><c:v>三月</c:v></c:pt></c:strCache></c:strRef></c:cat>` +
  `<c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:ptCount val="3"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20.5</c:v></c:pt><c:pt idx="2"><c:v>30</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>` +
  `<c:ser><c:idx val="1"/><c:tx><c:v>利润</c:v></c:tx><c:val><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:val></c:ser>` +
  `</c:barChart></c:plotArea></c:chart></c:chartSpace>`;

function fakePptx(withChart = true): Buffer {
  const entries = [
    { name: "ppt/presentation.xml", data: `<?xml version="1.0"?><p:presentation xmlns:p="x" xmlns:r="z"><p:sldIdLst><p:sldId id="1" r:id="rId1"/></p:sldIdLst></p:presentation>` },
    { name: "ppt/_rels/presentation.xml.rels", data: `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://x/slide" Target="slides/slide1.xml"/></Relationships>` },
    { name: "ppt/slides/slide1.xml", data: `<?xml version="1.0"?><p:sld xmlns:p="x" xmlns:a="y"><p:cSld><p:spTree/></p:cSld></p:sld>` },
  ];
  if (withChart) entries.push({ name: "ppt/charts/chart1.xml", data: CHART });
  return createZip(entries);
}

describe("batch171 chart data", () => {
  test("inspect 带图表清单（系列名/类别缺位/数值）", () => {
    const view = inspectOfficeBuffer(fakePptx());
    expect(view.charts).toHaveLength(1);
    expect(view.charts[0]?.part).toBe("ppt/charts/chart1.xml");
    expect(view.charts[0]?.series[0]).toEqual({
      name: "销量",
      categories: ["一月", null, "三月"],
      values: [10, 20.5, 30],
    });
    expect(view.charts[0]?.series[1]?.name).toBe("利润");
    expect(inspectOfficeBuffer(fakePptx(false)).charts).toEqual([]);
  });

  test("定点改数值/类别/系列名，其余部件字节原样", () => {
    const src = fakePptx();
    const { buffer, applied } = editChartBuffer(src, [
      { series: "销量", field: "value", point: 1, value: 99 },
      { series: 0, field: "category", point: 2, value: "四月" },
      { series: 1, field: "name", value: "毛利" },
    ]);
    expect(applied).toHaveLength(3);
    expect(applied[0]?.detail).toContain("只改缓存");
    const view = inspectOfficeBuffer(buffer);
    expect(view.charts[0]?.series[0]?.values).toEqual([10, 99, 30]);
    expect(view.charts[0]?.series[0]?.categories).toEqual(["一月", null, "四月"]);
    expect(view.charts[0]?.series[1]?.name).toBe("毛利");
    const before = readZipEntries(src).find((e) => e.name === "ppt/slides/slide1.xml")?.data;
    const after = readZipEntries(buffer).find((e) => e.name === "ppt/slides/slide1.xml")?.data;
    expect(after?.equals(before as Buffer)).toBe(true);
    // 数据源引用未动
    const chartXml = readZipEntries(buffer).find((e) => e.name === "ppt/charts/chart1.xml")?.data.toString("utf-8");
    expect(chartXml).toContain("Sheet1!$B$2:$B$4");
  });

  test("无图表/系列找不到/点位不存在/数值不合法明示报错", () => {
    expect(() => editChartBuffer(fakePptx(false), [{ series: 0, field: "value", point: 0, value: 1 }]))
      .toThrow("没有图表部件");
    expect(() => editChartBuffer(fakePptx(), [{ series: "不存在", field: "value", point: 0, value: 1 }]))
      .toThrow("找不到系列");
    expect(() => editChartBuffer(fakePptx(), [{ series: 0, field: "value", point: 9, value: 1 }]))
      .toThrow("没有第 9 个缓存点");
    expect(() => editChartBuffer(fakePptx(), [{ series: 0, field: "category", point: 1, value: "二月" }]))
      .toThrow("没有第 1 个缓存点");
    expect(() => editChartBuffer(fakePptx(), [{ series: 0, field: "value", point: 0, value: "x" }]))
      .toThrow("有限数字");
    expect(() => editChartBuffer(fakePptx(), [{ series: 5, field: "value", point: 0, value: 1 }]))
      .toThrow("系列序号不合法");
  });

  test("editOfficeFile chart-data 另存复核通过", () => {
    const dir = mkdtempSync(join(tmpdir(), "nyra171-"));
    const inPath = join(dir, "a.pptx");
    const outPath = join(dir, "b.pptx");
    writeFileSync(inPath, fakePptx());
    const r = editOfficeFile(inPath, outPath, {
      kind: "chart-data",
      edits: [{ series: "销量", field: "value", point: 0, value: 42 }],
    });
    expect(r.verified).toBe(true);
    expect(r.applied[0]?.kind).toBe("chart-data");
  });
});
