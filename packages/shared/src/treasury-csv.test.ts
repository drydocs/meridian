import { describe, expect, it } from "vitest";
import { treasuryFeesToCsv } from "./treasury-csv";

const row = {
  ledger: 1200,
  txHash: "abc123",
  eventIndex: 2,
  caller: "GCALLER",
  treasury: "GTREASURY",
  fee: "1000000",
  treasuryShares: "990000",
};

describe("treasuryFeesToCsv", () => {
  it("writes the header alone for no rows", () => {
    expect(treasuryFeesToCsv([])).toBe(
      "ledger,tx_hash,event_index,caller,treasury,fee,treasury_shares\n"
    );
  });

  it("writes one line per row in column order", () => {
    expect(
      treasuryFeesToCsv([row, { ...row, ledger: 1201, eventIndex: 0 }])
    ).toBe(
      [
        "ledger,tx_hash,event_index,caller,treasury,fee,treasury_shares",
        "1200,abc123,2,GCALLER,GTREASURY,1000000,990000",
        "1201,abc123,0,GCALLER,GTREASURY,1000000,990000",
        "",
      ].join("\n")
    );
  });

  it("quotes cells with separators and neutralises formula prefixes", () => {
    const csv = treasuryFeesToCsv([
      { ...row, caller: 'a,"b"', treasury: "=HYPERLINK(1)" },
    ]);
    expect(csv.split("\n")[1]).toBe(
      `1200,abc123,2,"a,""b""",'=HYPERLINK(1),1000000,990000`
    );
  });
});
