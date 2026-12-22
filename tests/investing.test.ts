import { describe, expect, it } from "vitest";
import { checkLot, closeOn, currencyOf, fromAccount, fromLots, heldFor, parseLots, totals } from "../src/lib/investing.ts";
import page from "../src/pages/Investing.tsx?raw";
import type { Bar, Order, Position } from "../src/lib/types.ts";

const bar = (day: string, c: number): Bar => ({ t: Date.parse(`${day}T05:00:00Z`), o: c, h: c, l: c, c, v: 1 });
const spy = [bar("2026-01-02", 100), bar("2026-01-05", 110), bar("2026-06-01", 120)];
const now = Date.parse("2026-06-02T12:00:00Z");
const lot = (o = {}) => ({ id: "a", symbol: "AAPL", name: "Apple", date: "2026-01-02", qty: 10, price: 10, fees: 0, ...o });

describe("investing", () => {
  it("uses the last close before a weekend and admits missing history", () => {
    expect(closeOn(spy, "2026-01-04")).toBe(100);
    expect(closeOn(spy, "2025-12-31")).toBeNull();
  });
  it("compares each purchase with the S&P 500 from its own day", () => {
    const [h] = fromLots([lot(), lot({ id: "b", date: "2026-01-05", price: 11 })], { AAPL: 15 }, spy, now);
    expect(h).toMatchObject({ qty: 20, cost: 210, value: 300, gain: 90, since: "2026-01-02" });
    expect(h.benchmark).toBeCloseTo(240);
    expect(totals([h])[0].versusMarket).toBeCloseTo(60);
  });
  it("counts fees and never adds euros to dollars", () => {
    const hs = fromLots([lot({ fees: 5 }), lot({ id: "b", symbol: "ASML.AMS" })], { AAPL: 10, "ASML.AMS": 12 }, spy, now);
    const t = totals(hs);
    expect(t.map((x) => [x.currency, x.cost, x.value])).toEqual([["USD", 105, 100], ["EUR", 100, 120]]);
    expect(t[1].versusMarket).toBeNull();
  });
  it("leaves out holdings without a price instead of counting a total loss", () => {
    const t = totals(fromLots([lot(), lot({ id: "b", symbol: "MSFT" })], { AAPL: 10 }, spy, now));
    expect(t[0]).toMatchObject({ cost: 100, value: 100, gain: 0, unpriced: 1 });
  });
  it("only dates an account position when its buys explain all of it", () => {
    const p = { symbol: "AAPL", qty: 10, avgPrice: 10, marketValue: 150 } as Position;
    const buy = { symbol: "AAPL", side: "buy", filledQty: 10, filledAvgPrice: 10, submittedAt: "2026-01-02T15:00:00Z" } as Order;
    expect(fromAccount([p], [buy], spy, now)[0]).toMatchObject({ since: "2026-01-02", benchmark: 120 });
    expect(fromAccount([p], [{ ...buy, filledQty: 4 }], spy, now)[0]).toMatchObject({ since: null, benchmark: null });
    expect(fromAccount([p], [buy, { ...buy, side: "sell", filledQty: 1 }], spy, now)[0].since).toBeNull();
  });
  it("refuses bad input and survives damaged saved data", () => {
    expect(checkLot(lot({ qty: Number.NaN }), new Date(now))).toBeTruthy();
    expect(checkLot(lot({ date: "2027-01-01" }), new Date(now))).toBeTruthy();
    expect(checkLot(lot({ symbol: "VOD.LON" }), new Date(now))).toBeTruthy();
    expect(currencyOf("SAP.DEX")).toBe("EUR");
    expect(parseLots("{oops")).toEqual([]);
    expect(parseLots(JSON.stringify([lot({ qty: -1 }), null, lot()]))).toHaveLength(1);
  });
  it("words holding time plainly", () => {
    expect([heldFor(null), heldFor(1), heldFor(20), heldFor(200), heldFor(900)]).toEqual(["—", "1 day", "3 weeks", "7 months", "2.5 years"]);
  });
  it("has no way to trade from the page", () => {
    expect(page).not.toMatch(/placeOrder|closePosition|cancelOrder|liquidateBot|runBot|saveBot|setBotStatus|decideProposal/);
  });
});
