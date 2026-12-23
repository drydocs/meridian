import { describe, it, expect } from "vitest";
import { toCsv } from "../../lib/csv";

describe("toCsv", () => {
  it("serializes simple rows with comma separators and newlines", () => {
    expect(
      toCsv([
        ["a", "b", "c"],
        [1, "two", null],
      ])
    ).toBe("a,b,c\n1,two,");
  });

  it("quotes fields containing commas, quotes, or newlines", () => {
    expect(toCsv([['hello, "world"', "line1\nline2"]])).toBe(
      '"hello, ""world""","line1\nline2"'
    );
  });

  it("neutralizes cells starting with =, +, -, or @ with a leading single quote", () => {
    const csv = toCsv([["=SUM(A1:A2)", "+1+2", "-3", "@cmd", "safe=value"]]);
    expect(csv).toBe("'=SUM(A1:A2),'+1+2,'-3,'@cmd,safe=value");
  });

  it("leaves negative numeric cells unescaped", () => {
    expect(toCsv([[-5.25, -1, 0]])).toBe("-5.25,-1,0");
  });

  it("escapes a string cell starting with = but not a number", () => {
    expect(toCsv([["=1+1", -2]])).toBe("'=1+1,-2");
  });
});
