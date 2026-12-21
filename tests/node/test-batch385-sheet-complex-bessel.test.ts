// 第 385 批守卫：电子表格复数与贝塞尔函数（本地假表）。
// 覆盖：COMPLEX 构造与后缀、IMREAL/IMAGINARY/IMABS/
// IMARGUMENT/IMCONJUGATE、四则 IMSUM/IMSUB/IMPRODUCT/
// IMDIV、IMPOWER/IMSQRT/IMEXP/IMLN/IMLOG10/IMLOG2、
// 复三角/双曲与倒数、i/j 混用与格式错误、BESSELJ/Y/I/K
// 各阶与大参数、负 x 奇偶性、阶数截断与参数域错误。
// 期望值取 Excel 文档例并以 mpmath 独立复算核定。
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

describe("batch385 复数与贝塞尔函数", () => {
  test("COMPLEX 构造、后缀与系数 1 省略", () => {
    const r = run(formulas({
      D1: "COMPLEX(3,4)",
      D2: 'COMPLEX(3,4,"j")',
      D3: "COMPLEX(0,1)",
      D4: "COMPLEX(0,-1)",
      D5: "COMPLEX(3,0)",
      D6: "COMPLEX(0,0)",
      D7: "COMPLEX(3,-1)",
      D8: "COMPLEX(0,2.5)",
      D9: 'COMPLEX(1,2,"x")',
      D10: "COMPLEX(1)",
    }));
    expect(valueOf(r, "D1")?.value).toBe("3+4i");
    expect(valueOf(r, "D2")?.value).toBe("3+4j");
    expect(valueOf(r, "D3")?.value).toBe("i");
    expect(valueOf(r, "D4")?.value).toBe("-i");
    expect(valueOf(r, "D5")?.value).toBe("3");
    expect(valueOf(r, "D6")?.value).toBe("0");
    expect(valueOf(r, "D7")?.value).toBe("3-i");
    expect(valueOf(r, "D8")?.value).toBe("2.5i");
    expect(valueOf(r, "D9")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D10")?.error).toBe("#VALUE!");
  });

  test("IMREAL/IMAGINARY/IMABS/IMARGUMENT/IMCONJUGATE", () => {
    const r = run(formulas({
      D1: 'IMREAL("3+4i")',
      D2: 'IMAGINARY("3+4i")',
      D3: 'IMABS("3+4i")',
      D4: 'IMARGUMENT("3+4i")',
      D5: 'IMCONJUGATE("3+4i")',
      D6: 'IMREAL("-2.5j")',
      D7: 'IMAGINARY("-2.5j")',
      D8: "IMABS(5)",
      D9: 'IMARGUMENT("0")',
      D10: 'IMCONJUGATE("3-4j")',
    }));
    expect(valueOf(r, "D1")?.value).toBe(3);
    expect(valueOf(r, "D2")?.value).toBe(4);
    expect(valueOf(r, "D3")?.value).toBe(5);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.9272952180016122, 12);
    expect(valueOf(r, "D5")?.value).toBe("3-4i");
    expect(valueOf(r, "D6")?.value).toBe(0);
    expect(valueOf(r, "D7")?.value).toBe(-2.5);
    expect(valueOf(r, "D8")?.value).toBe(5);
    expect(valueOf(r, "D9")?.error).toBe("#DIV/0!");
    expect(valueOf(r, "D10")?.value).toBe("3+4j");
  });

  test("复数四则与后缀随参数", () => {
    const r = run(formulas({
      D1: 'IMSUM("3+4i","5-3i")',
      D2: 'IMSUB("3+4i","5-3i")',
      D3: 'IMPRODUCT("3+4i","5-3i")',
      D4: 'IMDIV("3+4i","5-3i")',
      D5: 'IMSUM("1+2j","3+4j")',
      D6: 'IMPRODUCT("1+i","1+i","1+i")',
      D7: 'IMSUM("1E2+3i","1")',
      D8: 'IMDIV("1+i","0")',
    }));
    expect(valueOf(r, "D1")?.value).toBe("8+i");
    expect(valueOf(r, "D2")?.value).toBe("-2+7i");
    expect(valueOf(r, "D3")?.value).toBe("27+11i");
    expect(valueOf(r, "D4")?.value).toBe("0.088235294117647+0.852941176470588i");
    expect(valueOf(r, "D5")?.value).toBe("4+6j");
    expect(valueOf(r, "D6")?.value).toBe("-2+2i");
    expect(valueOf(r, "D7")?.value).toBe("101+3i");
    expect(valueOf(r, "D8")?.error).toBe("#NUM!");
  });

  test("IMPOWER/IMSQRT/IMEXP/IMLN/IMLOG10/IMLOG2", () => {
    const r = run(formulas({
      D1: 'IMPOWER("2+3i",3)',
      D2: 'IMPOWER("1+i",2)',
      D3: 'IMPOWER("3+4i",0.5)',
      D4: 'IMSQRT("3+4i")',
      D5: 'IMSQRT("-1")',
      D6: 'IMEXP("1+i")',
      D7: 'IMLN("3+4i")',
      D8: 'IMLOG10("3+4i")',
      D9: 'IMLOG2("3+4i")',
      D10: 'IMLN("0")',
      D11: 'IMPOWER("0",0)',
      D12: 'IMPOWER("2",-1)',
    }));
    expect(valueOf(r, "D1")?.value).toBe("-46+9i");
    expect(valueOf(r, "D2")?.value).toBe("2i");
    expect(valueOf(r, "D3")?.value).toBe("2+i");
    expect(valueOf(r, "D4")?.value).toBe("2+i");
    expect(valueOf(r, "D5")?.value).toBe("i");
    expect(valueOf(r, "D6")?.value).toBe("1.46869393991589+2.28735528717884i");
    expect(valueOf(r, "D7")?.value).toBe("1.6094379124341+0.927295218001612i");
    expect(valueOf(r, "D8")?.value).toBe("0.698970004336019+0.402719196273373i");
    expect(valueOf(r, "D9")?.value).toBe("2.32192809488736+1.33780421245098i");
    expect(valueOf(r, "D10")?.error).toBe("#NUM!");
    expect(valueOf(r, "D11")?.error).toBe("#NUM!");
    expect(valueOf(r, "D12")?.value).toBe("0.5");
  });

  test("复三角、双曲与倒数函数", () => {
    const r = run(formulas({
      D1: 'IMSIN("3+4i")',
      D2: 'IMCOS("3+4i")',
      D3: 'IMTAN("3+4i")',
      D4: 'IMSINH("3+4i")',
      D5: 'IMCOSH("1+2i")',
      D6: 'IMSEC("1+2i")',
      D7: 'IMCSC("1+2i")',
      D8: 'IMCOT("1+2i")',
      D9: 'IMSECH("1+2i")',
      D10: 'IMCSCH("1+2i")',
      D11: 'IMSEC("0")',
      D12: 'IMSIN("0")',
    }));
    expect(valueOf(r, "D1")?.value).toBe("3.85373803791938-27.0168132580039i");
    expect(valueOf(r, "D2")?.value).toBe("-27.0349456030742-3.85115333481178i");
    expect(valueOf(r, "D3")?.value).toBe("-0.000187346204629478+0.999355987381473i");
    expect(valueOf(r, "D4")?.value).toBe("-6.548120040911-7.61923172032141i");
    expect(valueOf(r, "D5")?.value).toBe("-0.64214812471552+1.06860742138278i");
    expect(valueOf(r, "D6")?.value).toBe("0.151176298265577+0.226973675393722i");
    expect(valueOf(r, "D7")?.value).toBe("0.228375065599687-0.141363021612408i");
    expect(valueOf(r, "D8")?.value).toBe("0.0327977555337526-0.984329226458191i");
    expect(valueOf(r, "D9")?.value).toBe("-0.41314934426694-0.687527438655479i");
    expect(valueOf(r, "D10")?.value).toBe("-0.221500930850509-0.6354937992539i");
    expect(valueOf(r, "D11")?.value).toBe("1");
    expect(valueOf(r, "D12")?.value).toBe("0");
  });

  test("i/j 混用、格式不合与溢出明示报错", () => {
    const r = run(formulas({
      D1: 'IMSUM("1+2i","3+4j")',
      D2: 'IMREAL("abc")',
      D3: 'IMREAL("3+4")',
      D4: 'IMREAL("")',
      D5: 'IMEXP("1000")',
      D6: 'IMPRODUCT("1E200+1E200i","1E200")',
      D7: 'IMREAL(TRUE)',
      D8: "IMTANZ(\"1+i\")",
    }));
    expect(valueOf(r, "D1")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D2")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D3")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D4")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D5")?.error).toBe("#NUM!");
    expect(valueOf(r, "D6")?.error).toBe("#NUM!");
    expect(valueOf(r, "D7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D8")?.error).toBe("#NAME?");
  });

  test("BESSELJ/BESSELY 各阶与大参数", () => {
    const r = run(formulas({
      D1: "BESSELJ(1.5,0)",
      D2: "BESSELJ(1.5,1)",
      D3: "BESSELJ(5,2)",
      D4: "BESSELY(1.5,0)",
      D5: "BESSELY(1.5,1)",
      D6: "BESSELY(5,2)",
      D7: "BESSELJ(20,0)",
      D8: "BESSELY(20,1)",
      D9: "BESSELJ(100,3)",
      D10: "BESSELY(100,3)",
      D11: "BESSELJ(2,10)",
      D12: "BESSELY(2,10)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(0.5118276717359181, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.5579365079100996, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(0.04656511627775222, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.3824489237977588, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(-0.4123086269739113, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.3676628826055245, 12);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(0.1670246643405832, 12);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(-0.1655116143625213, 10);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.07628420172033194, 12);
    expect(valueOf(r, "D10")?.value).toBeCloseTo(0.02344578668776043, 12);
    expect(valueOf(r, "D11")?.value).toBeCloseTo(2.5153862827167363e-7, 18);
    expect(valueOf(r, "D12")?.value).toBeCloseTo(-129184.5422080393, 6);
  });

  test("BESSELI/BESSELK 各阶与大参数", () => {
    const r = run(formulas({
      D1: "BESSELI(1.5,0)",
      D2: "BESSELI(1.5,1)",
      D3: "BESSELI(5,2)",
      D4: "BESSELK(1.5,0)",
      D5: "BESSELK(1.5,1)",
      D6: "BESSELK(5,2)",
      D7: "BESSELK(20,0)",
      D8: "BESSELI(20,0)",
      D9: "BESSELK(0.5,0)",
      D10: "BESSELI(2,10)",
      D11: "BESSELK(2,10)",
      D12: "BESSELK(3,1)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(1.6467231897728908, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.9816664285779076, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(17.505614966624236, 10);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(0.2138055626475253, 12);
    expect(valueOf(r, "D5")?.value).toBeCloseTo(0.2773878004568438, 12);
    expect(valueOf(r, "D6")?.value).toBeCloseTo(0.00530894371222346, 14);
    expect(valueOf(r, "D7")?.value).toBeCloseTo(5.741237815336525e-10, 20);
    expect(valueOf(r, "D8")?.value).toBeCloseTo(43558282.55955353, 5);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.9244190712276659, 12);
    expect(valueOf(r, "D10")?.value).toBeCloseTo(3.016963879350684e-7, 18);
    expect(valueOf(r, "D11")?.value).toBeCloseTo(162482.4039795591, 6);
    expect(valueOf(r, "D12")?.value).toBeCloseTo(0.04015643112819418, 12);
  });

  test("贝塞尔负 x 奇偶性、零点与阶数截断", () => {
    const r = run(formulas({
      D1: "BESSELJ(-1.5,1)",
      D2: "BESSELJ(-1.5,2)",
      D3: "BESSELI(-1.5,1)",
      D4: "BESSELI(-1.5,0)",
      D5: "BESSELJ(0,0)",
      D6: "BESSELJ(0,2)",
      D7: "BESSELI(0,0)",
      D8: "BESSELI(0,3)",
      D9: "BESSELJ(1.5,1.9)",
      D10: "BESSELK(1.5,1.9)",
    }));
    expect(valueOf(r, "D1")?.value).toBeCloseTo(-0.5579365079100996, 12);
    expect(valueOf(r, "D2")?.value).toBeCloseTo(0.23208767214421473, 12);
    expect(valueOf(r, "D3")?.value).toBeCloseTo(-0.9816664285779076, 12);
    expect(valueOf(r, "D4")?.value).toBeCloseTo(1.6467231897728908, 12);
    expect(valueOf(r, "D5")?.value).toBe(1);
    expect(valueOf(r, "D6")?.value).toBe(0);
    expect(valueOf(r, "D7")?.value).toBe(1);
    expect(valueOf(r, "D8")?.value).toBe(0);
    expect(valueOf(r, "D9")?.value).toBeCloseTo(0.5579365079100996, 12);
    expect(valueOf(r, "D10")?.value).toBeCloseTo(0.2773878004568438, 12);
  });

  test("贝塞尔参数域与个数错误", () => {
    const r = run(formulas({
      D1: "BESSELY(0,0)",
      D2: "BESSELK(0,1)",
      D3: "BESSELK(-1,0)",
      D4: "BESSELY(-2,1)",
      D5: "BESSELJ(1.5,-1)",
      D6: "BESSELI(1.5,-2)",
      D7: "BESSELJ(1.5)",
      D8: "BESSELI(1000,0)",
      D9: "BESSELJ(1.5,0,1)",
    }));
    for (const ref of ["D1", "D2", "D3", "D4", "D5", "D6", "D8"]) {
      expect(valueOf(r, ref)?.error).toBe("#NUM!");
    }
    expect(valueOf(r, "D7")?.error).toBe("#VALUE!");
    expect(valueOf(r, "D9")?.error).toBe("#VALUE!");
  });
});
