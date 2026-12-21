// 第 381 批守卫：电子表格债券类函数（本地假表）。
// 覆盖：付息日 COUP*、PRICE/YIELD（含单期单利折现与
// 求逆往返）、ACCRINT/ACCRINTM、DURATION/MDURATION、
// 折价证券 DISC/INTRATE/RECEIVED/PRICEDISC/YIELDDISC、
// PRICEMAT/YIELDMAT、国库券 TBILL*（含超半年等值收益
// 率）、basis 计日与月末锚定、参数域与个数错误。期望值
// 取 Excel 文档例并独立复算核定。
import { describe, expect, test } from "bun:test";
import { evaluateWorkbook, type SheetInput } from "../../src/sheetCalc.ts";

function valueOf(
  r: ReturnType<typeof evaluateWorkbook>, ref: string, sheetName = "表1",
) {
  return r.sheets.find((s) => s.name === sheetName)?.cells.find((c) => c.ref === ref);
}

function run(cells: SheetInput["cells"]) {
  return evaluateWorkbook([{ name: "表1", cells }]);
}

function formulas(map: Record<string, string>): SheetInput["cells"] {
  return Object.entries(map).map(([ref, formula]) => ({
    ref, value: 0, formula,
  }));
}

describe("batch381 债券类函数", () => {
  test("COUP* 付息日与天数（实际/实际）", () => {
    const r = run(formulas({
      D1: "COUPNUM(DATE(2007,1,25),DATE(2008,11,15),2,1)",
      D2: "COUPPCD(DATE(2007,1,25),DATE(2008,11,15),2,1)",
      D3: "COUPNCD(DATE(2007,1,25),DATE(2008,11,15),2,1)",
      D4: "COUPDAYBS(DATE(2007,1,25),DATE(2008,11,15),2,1)",
      D5: "COUPDAYS(DATE(2007,1,25),DATE(2008,11,15),2,1)",
      D6: "COUPDAYSNC(DATE(2007,1,25),DATE(2008,11,15),2,1)",
      D7: "DATE(2006,11,15)",
      D8: "DATE(2007,5,15)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(4);
    expect(valueOf(r, "D2")?.value).toBe(valueOf(r, "D7")?.value);
    expect(valueOf(r, "D3")?.value).toBe(valueOf(r, "D8")?.value);
    expect(valueOf(r, "D4")?.value).toBe(71);
    expect(valueOf(r, "D5")?.value).toBe(181);
    expect(valueOf(r, "D6")?.value).toBe(110);
  });

  test("付息日月末锚定与 basis 计日", () => {
    const r = run(formulas({
      // 到期 8/31、半年付：下一付息日 2/28（钳制），锚定日保留。
      D1: "COUPNCD(DATE(2024,8,31),DATE(2025,8,31),2,1)",
      D2: "DATE(2025,2,28)",
      // 结算恰在付息日：上一付息日即结算日，应计 0。
      D3: "COUPPCD(DATE(2024,1,31),DATE(2025,1,31),2,0)",
      D4: "DATE(2024,1,31)",
      D5: "COUPDAYBS(DATE(2024,1,31),DATE(2025,1,31),2,0)",
      // basis 3 付息期天数 365/2，basis 2 为 360/2。
      D6: "COUPDAYS(DATE(2024,1,15),DATE(2025,1,15),2,3)",
      D7: "COUPDAYS(DATE(2024,1,15),DATE(2025,1,15),2,2)",
      // 美式 30/360：1/31 至 3/31 应计 60 天。
      D8: "COUPDAYBS(DATE(2024,3,31),DATE(2025,1,31),2,0)",
      // frequency 向零截断。
      D9: "COUPNUM(DATE(2024,1,15),DATE(2025,1,15),2.9,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBe(valueOf(r, "D2")?.value);
    expect(valueOf(r, "D3")?.value).toBe(valueOf(r, "D4")?.value);
    expect(valueOf(r, "D5")?.value).toBe(0);
    expect(valueOf(r, "D6")?.value).toBe(182.5);
    expect(valueOf(r, "D7")?.value).toBe(180);
    expect(valueOf(r, "D8")?.value).toBe(60);
    expect(valueOf(r, "D9")?.value).toBe(2);
  });

  test("PRICE/YIELD 文档例与往返", () => {
    const r = run(formulas({
      D1: "PRICE(DATE(2008,2,15),DATE(2017,11,15),5.75%,6.5%,100,2,0)",
      D2: "YIELD(DATE(2008,2,15),DATE(2017,11,15),5.75%,D1,100,2,0)",
      // 零票面年付：100/1.05^2。
      D3: "PRICE(DATE(2024,1,15),DATE(2026,1,15),0%,5%,100,1,1)",
      // 票面=收益率且结算在付息日：平价。
      D4: "PRICE(DATE(2024,1,15),DATE(2026,1,15),5%,5%,100,2,1)",
      // 高价对应负收益率，求逆不钳制为非负。
      D5: "YIELD(DATE(2024,1,15),DATE(2026,1,15),5%,120,100,2,1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(94.63436162132214, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.065, 10);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(100 / 1.05 ** 2, 10);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(100, 9);
    expect(valueOf(r, "D5")?.value as number).toBeLessThan(0);
    const y = valueOf(r, "D5")?.value as number;
    expect(Number.isFinite(y)).toBe(true);
    // 负收益率喂回 PRICE 按 Excel 域外 #NUM!。
    const back = run(formulas({
      D1: "PRICE(DATE(2024,1,15),DATE(2026,1,15),5%,-1%,100,2,1)",
    }));
    expect(valueOf(back, "D1")?.error).toBe("#NUM!");
  });

  test("PRICE/YIELD 只剩一期付息单利折现", () => {
    const r = run(formulas({
      // 结算 4/15、到期 7/15：A=DSC=90、E=180，单利折现。
      D1: "PRICE(DATE(2024,4,15),DATE(2024,7,15),5%,4%,100,2,0)",
      D2: "YIELD(DATE(2024,4,15),DATE(2024,7,15),5%,D1,100,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(
      102.5 / (1 + 0.5 * 0.02) - 2.5 * 0.5, 10,
    );
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.04, 10);
  });

  test("ACCRINT calc_method 与 ACCRINTM", () => {
    const r = run(formulas({
      D1: "ACCRINT(DATE(2008,3,1),DATE(2008,8,31),DATE(2008,5,1),10%,1000,2,0,TRUE)",
      // calc_method 为假自 first_interest 计，晚于结算为负。
      D2: "ACCRINT(DATE(2008,3,1),DATE(2008,8,31),DATE(2008,5,1),10%,1000,2,0,FALSE)",
      D3: "ACCRINTM(DATE(2008,4,1),DATE(2008,6,15),10%,1000,3)",
      // 缺省 par=1000、frequency=2、basis=0、calc_method=TRUE：
      // 1/15 至 4/15 共 90 天（30/360），1000*6%/2*90/180=15。
      D4: "ACCRINT(DATE(2024,1,15),DATE(2024,7,15),DATE(2024,4,15),6%)",
      // 跨准付息期分段：发行 2023-10-15、首息 2024-07-15、
      // 结算 2024-04-15，basis 0 两段各 90/180。
      D5: "ACCRINT(DATE(2023,10,15),DATE(2024,7,15),DATE(2024,4,15),6%,1000,2,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(16.666666666666668, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(-33.333333333333336, 9);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(20.54794520547945, 9);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(15, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(30, 10);
  });

  test("DURATION/MDURATION 文档例", () => {
    const r = run(formulas({
      D1: "DURATION(DATE(2008,1,1),DATE(2016,1,1),8%,9%,2,1)",
      D2: "MDURATION(DATE(2008,1,1),DATE(2016,1,1),8%,9%,2,1)",
      // 零票面：久期即距到期年数。
      D3: "DURATION(DATE(2024,1,15),DATE(2026,1,15),0%,5%,1,1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(5.993774955545185, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(5.735669813918838, 9);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(2, 10);
  });

  test("折价证券 DISC/INTRATE/RECEIVED/PRICEDISC/YIELDDISC", () => {
    const r = run(formulas({
      D1: "DISC(DATE(2007,1,25),DATE(2007,6,15),97.975,100,1)",
      D2: "INTRATE(DATE(2008,2,15),DATE(2008,5,15),1000000,1014420,2)",
      D3: "RECEIVED(DATE(2008,2,15),DATE(2008,5,15),1000000,5.75%,2)",
      D4: "PRICEDISC(DATE(2008,2,15),DATE(2008,3,1),5.25%,100,2)",
      D5: "YIELDDISC(DATE(2008,2,15),DATE(2008,3,1),D4,100,2)",
      // basis 0 距到期按 30/360：1/15 至 7/15 为 180 天。
      D6: "PRICEDISC(DATE(2024,1,15),DATE(2024,7,15),4%,100,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.0524202127659576, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.05768, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(1014584.6544071021, 6);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(99.78125, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.05261509552145318, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(98, 10);
  });

  test("PRICEMAT/YIELDMAT 文档例与往返", () => {
    const r = run(formulas({
      D1: "PRICEMAT(DATE(2008,2,15),DATE(2008,4,13),DATE(2007,11,11),6.1%,6.1%,0)",
      D2: "YIELDMAT(DATE(2008,2,15),DATE(2008,4,13),DATE(2007,11,11),6.1%,D1,0)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(99.98449887555694, 9);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.061, 10);
  });

  test("国库券 TBILL* 与超半年等值收益率", () => {
    const r = run(formulas({
      D1: "TBILLPRICE(DATE(2008,3,31),DATE(2008,6,1),9%)",
      D2: "TBILLYIELD(DATE(2008,3,31),DATE(2008,6,1),98.45)",
      D3: "TBILLEQ(DATE(2008,3,31),DATE(2008,6,1),9.14%)",
      // DSM=365：价格 90.875，等值收益率按半年复利加零头解。
      D4: "TBILLPRICE(DATE(2024,1,1),DATE(2024,12,31),9%)",
      D5: "TBILLEQ(DATE(2024,1,1),DATE(2024,12,31),9%)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(98.45, 10);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.09141696292534264, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.09415149356594303, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(90.875, 10);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.09801111030950427, 12);
    // 等值收益率须满足半年复利加零头单利的定价方程。
    const i = valueOf(r, "D5")?.value as number;
    expect((1 + i / 2) * (1 + i * 0.5)).toBeCloseTo(100 / 90.875, 10);
  });

  test("参数域与个数错误", () => {
    const r = run(formulas({
      D1: "PRICE(DATE(2025,1,15),DATE(2024,1,15),5%,5%,100,2,0)",
      D2: "PRICE(DATE(2024,1,15),DATE(2025,1,15),5%,5%,100,3,0)",
      D3: "PRICE(DATE(2024,1,15),DATE(2025,1,15),5%,5%,100,2,5)",
      D4: "PRICE(DATE(2024,1,15),DATE(2025,1,15),-5%,5%,100,2,0)",
      D5: "YIELD(DATE(2024,1,15),DATE(2025,1,15),5%,0,100,2,0)",
      D6: "ACCRINT(DATE(2024,5,1),DATE(2024,7,15),DATE(2024,4,15),6%)",
      D7: "TBILLPRICE(DATE(2024,1,1),DATE(2025,6,1),9%)",
      D8: "DISC(DATE(2024,7,15),DATE(2024,1,15),98,100,0)",
      D9: "PRICE(DATE(2024,1,15),DATE(2025,1,15),5%,5%,100)",
      D10: "ODDFPRICE(DATE(2024,1,1),DATE(2025,1,1),DATE(2024,7,1),5%,5%,100,2)",
      D11: "RECEIVED(DATE(2024,1,15),DATE(2024,7,15),1000,300%,0)",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#NUM!");
    expect(valueOf(r, "D2")?.error).toBe("#NUM!");
    expect(valueOf(r, "D3")?.error).toBe("#NUM!");
    expect(valueOf(r, "D4")?.error).toBe("#NUM!");
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#NUM!");
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
    expect(valueOf(r, "D9")?.error).toBe("#VALUE!");
    // 不规则首期第 399 批已支持，此处参数不足明示 #VALUE!。
    expect(valueOf(r, "D10")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D11")?.error).toBe("#NUM!");
  });
});
