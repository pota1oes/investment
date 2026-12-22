import { describe, expect, it } from "vitest";
import { amount, parseSummary, readRevolut } from "../src/lib/revolut.ts";

const HEAD = "Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate";
const file = (...rows: string[]) => [HEAD, ...rows].join("\n");
const buy = (d: string, t: string, q: number, p: number, total = q * p) => `${d}T10:00:00.000Z,${t},BUY - MARKET,${q},$${p},$${total},USD,1.1`;

describe("Revolut statement", () => {
  it("reads amounts in every style Revolut uses", () => {
    expect(["USD 1,234.56", "$12.30", "-$5", "1.234,56 €", "0,125", "1,000", ""].map(amount)).toEqual([1234.56, 12.3, -5, 1234.56, 0.125, 1000, Number.NaN]);
  });
  it("sells the oldest shares first and keeps fees in the cost", () => {
    const { lots, summary } = readRevolut(file(
      "2026-01-01T09:00:00Z,,CASH TOP-UP,,,$500,USD,1.1",
      buy("2026-01-02", "AAPL", 2, 100, 201), buy("2026-02-02", "AAPL", 2, 120),
      "2026-03-02T10:00:00Z,AAPL,SELL - LIMIT,3,USD 150,USD 450,USD,1.1",
      "2026-03-05T10:00:00Z,AAPL,DIVIDEND,,,$1.50,USD,1.1", "2026-03-06T10:00:00Z,AAPL,DIVIDEND TAX (CORRECTION),,,-$0.20,USD,1.1",
      "2026-03-07T10:00:00Z,,CUSTODY FEE,,,-$0.10,USD,1.1",
    ));
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({ symbol: "AAPL", qty: 1, price: 120, date: "2026-02-02", source: "revolut" });
    expect(summary.realized.USD).toBeCloseTo(450 - 201 - 120);
    expect(summary.dividends.USD).toBeCloseTo(1.3);
    expect(summary).toMatchObject({ trades: 3, from: "2026-01-01", to: "2026-03-07", warnings: [] });
  });
  it("reads newest-first, semicolon files with euros and decimal commas", () => {
    const text = `\uFEFF${HEAD.replace(/,/g, ";")}\r\n2026-05-02T10:00:00Z;VUAA;SELL - MARKET;0,5;€110;€55;EUR;1\r\n2026-05-01T10:00:00Z;VUAA;BUY - MARKET;1,5;€100;€150;EUR;1\r\n`;
    const { lots, summary } = readRevolut(text);
    expect(lots[0]).toMatchObject({ symbol: "VUAA.DEX", name: "VUAA", qty: 1 });
    expect(summary.realized.EUR).toBeCloseTo(5);
  });
  it("applies stock splits without changing what was paid", () => {
    const { lots } = readRevolut(file(buy("2026-01-02", "NVDA", 2, 1000), "2026-02-01T10:00:00Z,NVDA,STOCK SPLIT,18,,$0,USD,1.1"));
    expect(lots[0].qty).toBeCloseTo(20);
    expect(lots[0].qty * lots[0].price).toBeCloseTo(2000);
  });
  it("uses the share's own currency when the account pays in another", () => {
    const { lots } = readRevolut(file("2026-01-02T10:00:00Z,AAPL,BUY - MARKET,2,USD 100,EUR 180,EUR,1.1"));
    expect(lots[0]).toMatchObject({ symbol: "AAPL", price: 100 });
  });
  it("stops instead of guessing", () => {
    expect(() => readRevolut("Date,Description,Amount\n2026-01-01,x,1")).toThrow(/not the right Revolut file/);
    expect(() => readRevolut(HEAD)).toThrow(/no rows/);
    expect(() => readRevolut(file(buy("2026-01-02", "AAPL", 1, 100), "2026-01-03T10:00:00Z,AAPL,SELL - MARKET,2,$100,$200,USD,1"))).toThrow(/More AAPL/);
    expect(() => readRevolut(file(buy("2026-01-02", "AAPL", 10, 100, 100)))).toThrow(/does not match/);
    expect(() => readRevolut(file("soon,AAPL,BUY - MARKET,1,$1,$1,USD,1"))).toThrow(/date/);
  });
  it("says what it left out", () => {
    const { lots, summary } = readRevolut(file("2026-01-02T10:00:00Z,VOD,BUY - MARKET,1,GBX 70,GBP 0.70,GBP,1", "2026-01-03T10:00:00Z,ABC,MERGER - STOCK,1,,,USD,1"));
    expect(lots).toHaveLength(0);
    expect(summary.warnings).toHaveLength(2);
  });
  it("warns about shares moved in or out, but not between Revolut's own companies", () => {
    const { summary } = readRevolut(file("2026-01-02T10:00:00Z,AAPL,TRANSFER IN,1,,,USD,1", "2026-01-03T10:00:00Z,AAPL,TRANSFER FROM REVOLUT TRADING LTD TO REVOLUT SECURITIES EUROPE UAB,1,,$0,USD,1"));
    expect(summary.warnings).toHaveLength(1);
  });
  it("puts a purchase before a sale on the same day when there is no time", () => {
    const { lots, summary } = readRevolut(file("2026-01-02,AAPL,SELL - MARKET,1,$110,$110,USD,1", "2026-01-02,AAPL,BUY - MARKET,1,$100,$100,USD,1"));
    expect(lots).toHaveLength(0);
    expect(summary.realized.USD).toBeCloseTo(10);
  });
  it("survives damaged saved data", () => {
    expect(parseSummary("{bad")).toBeNull();
    expect(parseSummary("{}")).toBeNull();
  });
});
