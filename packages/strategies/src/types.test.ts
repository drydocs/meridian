import { describe, expect, it } from "vitest";
import { Decimal } from "./decimal";
import {
  FixedPointDecimal,
  InvalidFixedPointStringError,
  toDecimal,
  toFixedPoint,
} from "./types";

describe("FixedPointDecimal.fromString", () => {
  it("parses whole, fractional and signed literals exactly", () => {
    expect(FixedPointDecimal.fromString("12").toStroops()).toBe(120_000_000n);
    expect(FixedPointDecimal.fromString("0.0000001").toStroops()).toBe(1n);
    expect(FixedPointDecimal.fromString("-12.5").toStroops()).toBe(
      -125_000_000n
    );
    expect(FixedPointDecimal.fromString("+1.25").toStroops()).toBe(12_500_000n);
  });

  it("accepts exactly 7 fractional digits", () => {
    expect(FixedPointDecimal.fromString("1.1234567").toStroops()).toBe(
      11_234_567n
    );
  });

  it.each(["0.00000001", "1.12345678", "-3.1234567891"])(
    "rejects %s, which has more than 7 fractional digits",
    (input) => {
      expect(() => FixedPointDecimal.fromString(input)).toThrow(
        InvalidFixedPointStringError
      );
    }
  );

  it("reports excess decimals with a typed error that keeps the input", () => {
    try {
      FixedPointDecimal.fromString("1.12345678");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidFixedPointStringError);
      expect(error).toBeInstanceOf(TypeError);
      expect((error as InvalidFixedPointStringError).reason).toBe(
        "excess-decimals"
      );
      expect((error as InvalidFixedPointStringError).input).toBe("1.12345678");
    }
  });

  it.each([
    "",
    " ",
    "abc",
    "1.2.3",
    "1e-7",
    "1,5",
    ".5",
    "5.",
    "--1",
    " 1",
    "1 ",
    "0x10",
    "NaN",
  ])("rejects non-numeric text %j", (input) => {
    try {
      FixedPointDecimal.fromString(input);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidFixedPointStringError);
      expect((error as InvalidFixedPointStringError).reason).toBe(
        "non-numeric"
      );
    }
  });
});

describe("FixedPointDecimal arithmetic", () => {
  const fp = FixedPointDecimal.fromString;

  it("adds, subtracts and compares", () => {
    expect(fp("1.5").add(fp("2.25")).toString()).toBe("3.75");
    expect(fp("1.5").sub(fp("2.25")).toString()).toBe("-0.75");
    expect(fp("1").compareTo(fp("2"))).toBe(-1);
    expect(fp("2").compareTo(fp("1"))).toBe(1);
    expect(fp("2").compareTo(fp("2.0"))).toBe(0);
    expect(fp("2").equals(fp("2.0000000"))).toBe(true);
  });

  it("truncates toward zero in mul and div, for both signs", () => {
    expect(fp("100").mul(fp("0.003")).toString()).toBe("0.3");
    expect(fp("0.0000001").mul(fp("0.5")).toStroops()).toBe(0n);
    expect(fp("-0.0000001").mul(fp("0.5")).toStroops()).toBe(0n);
    expect(fp("1").div(fp("3")).toString()).toBe("0.3333333");
    expect(fp("-2").div(fp("3")).toString()).toBe("-0.6666666");
  });

  it("throws RangeError on division by zero", () => {
    expect(() => fp("1").div(fp("0"))).toThrow(RangeError);
  });

  it("formats without trailing zeros", () => {
    expect(fp("10").toString()).toBe("10");
    expect(fp("0.5000000").toString()).toBe("0.5");
    expect(fp("-0.0000001").toString()).toBe("-0.0000001");
    expect(FixedPointDecimal.fromStroops(-5n).toString()).toBe("-0.0000005");
  });
});

describe("toFixedPoint / toDecimal", () => {
  it("round-trips FixedPointDecimal -> Decimal -> FixedPointDecimal", () => {
    for (const text of ["0", "1", "-1", "123.456789", "-0.0000001"]) {
      const value = FixedPointDecimal.fromString(text);
      expect(toFixedPoint(toDecimal(value)).equals(value)).toBe(true);
      expect(toFixedPoint(toDecimal(value, 18)).equals(value)).toBe(true);
    }
  });

  it("round-trips Decimal -> FixedPointDecimal -> Decimal at scale 7", () => {
    const decimal = Decimal.fromString("42.1234567");
    expect(toDecimal(toFixedPoint(decimal)).eq(decimal)).toBe(true);
  });

  it("widens to the requested scale without changing the value", () => {
    const wide = toDecimal(FixedPointDecimal.fromString("1.5"), 18);
    expect(wide.scale).toBe(18);
    expect(wide.toString()).toBe("1.500000000000000000");
    expect(toDecimal(FixedPointDecimal.fromString("1.5")).scale).toBe(7);
  });

  it("rounds half-up when a finer Decimal is narrowed to scale 7", () => {
    expect(toFixedPoint(Decimal.fromString("0.00000005", 8)).toStroops()).toBe(
      1n
    );
    expect(toFixedPoint(Decimal.fromString("0.00000004", 8)).toStroops()).toBe(
      0n
    );
  });
});
