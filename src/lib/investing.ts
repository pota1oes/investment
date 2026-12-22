// The sums behind the Investing page. Everything here describes what already happened:
// what was put in, what it is worth now, and how that compares with the S&P 500.
import { isEuSymbol } from "../../supabase/functions/_shared/engine.ts";
import type { Bar, Order, Position } from "./types.ts";

const DAY = 86_400_000;

/** A purchase you made at another broker, typed in by hand. Nothing here can place an order. */
export interface Lot {
  id: string;
  symbol: string;
  name: string;
  date: string; // yyyy-mm-dd
  qty: number;
  price: number; // per share, in the currency the share trades in
  fees: number;
  /** Set when it came from a Revolut statement. Loading a new statement replaces these. */
  source?: "revolut";
}
export type Currency = "USD" | "EUR";

export interface Holding {
  symbol: string;
  source: "account" | "elsewhere" | "revolut";
  currency: Currency;
  qty: number;
  cost: number;
  value: number | null;
  gain: number | null;
  gainPct: number | null;
  since: string | null;
  days: number | null;
  /** What the same money put in the S&P 500 on the same days would be worth now. */
  benchmark: number | null;
}

// Only exchanges that trade in euros, so amounts can be added up without an exchange rate.
const EURO = new Set(["AMS", "PAR", "DEX", "FRK", "BRU", "LIS"]);
export function currencyOf(symbol: string): Currency | null {
  if (!isEuSymbol(symbol)) return "USD";
  return EURO.has(symbol.slice(-3)) ? "EUR" : null;
}

/** The last close on or before a date. Null when the price history does not reach that far back. */
export function closeOn(bars: Bar[], date: string): number | null {
  const end = Date.parse(`${date}T23:59:59Z`);
  if (!bars.length || bars[0].t > end) return null;
  let found: number | null = null;
  for (const b of bars) {
    if (b.t > end) break;
    found = b.c;
  }
  return found;
}

export function checkLot(l: Omit<Lot, "id">, today = new Date()): string | null {
  if (!l.symbol) return "Pick a stock or fund first.";
  if (!currencyOf(l.symbol)) return `${l.symbol} does not trade in dollars or euros, which this page cannot add up yet.`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.date) || Number.isNaN(Date.parse(l.date))) return "Fill in the date you bought it.";
  if (Date.parse(l.date) > today.getTime()) return "The date is in the future.";
  if (!(l.qty > 0) || !Number.isFinite(l.qty)) return "Fill in how many you bought.";
  if (!(l.price > 0) || !Number.isFinite(l.price)) return "Fill in the price you paid for one.";
  if (!(l.fees >= 0) || !Number.isFinite(l.fees)) return "Fees cannot be negative.";
  return null;
}

const daysSince = (date: string | null, now: number) => (date ? Math.max(0, Math.floor((now - Date.parse(date)) / DAY)) : null);

export function fromLots(lots: Lot[], prices: Record<string, number>, spy: Bar[], now = Date.now()): Holding[] {
  const spyNow = spy.at(-1)?.c ?? null;
  const bySymbol = new Map<string, Lot[]>();
  for (const l of lots) bySymbol.set(l.symbol, [...(bySymbol.get(l.symbol) ?? []), l]);
  return [...bySymbol].map(([symbol, own]) => {
    const currency = currencyOf(symbol) ?? "USD";
    const qty = own.reduce((a, l) => a + l.qty, 0);
    const cost = own.reduce((a, l) => a + l.qty * l.price + l.fees, 0);
    const value = prices[symbol] != null ? qty * prices[symbol] : null;
    const since = own.map((l) => l.date).sort()[0];
    // Without exchange rates a dollar index says little about money put in as euros.
    let benchmark: number | null = currency === "USD" && spyNow != null ? 0 : null;
    for (const l of own) {
      const then = closeOn(spy, l.date);
      benchmark = benchmark == null || then == null ? null : benchmark + ((l.qty * l.price + l.fees) / then) * spyNow!;
    }
    return {
      symbol, source: own.every((l) => l.source === "revolut") ? "revolut" as const : "elsewhere" as const, currency, qty, cost, value,
      gain: value == null ? null : value - cost, gainPct: value == null || !cost ? null : (value / cost - 1) * 100,
      since, days: daysSince(since, now), benchmark,
    };
  });
}

export function fromAccount(positions: Position[], orders: Order[], spy: Bar[], now = Date.now()): Holding[] {
  const spyNow = spy.at(-1)?.c ?? null;
  return positions.map((p) => {
    const cost = p.qty * p.avgPrice;
    const filled = orders.filter((o) => o.symbol.replace("/", "") === p.symbol.replace("/", "") && o.filledQty > 0 && o.filledAvgPrice != null);
    const buys = filled.filter((o) => o.side === "buy");
    // The order list is limited. Dates are only shown when the buys in it explain the whole position.
    const known = buys.length > 0 && buys.length === filled.length
      && Math.abs(buys.reduce((a, o) => a + o.filledQty, 0) - p.qty) < 1e-6 * Math.max(1, p.qty);
    const since = known ? buys.map((o) => o.submittedAt.slice(0, 10)).sort()[0] : null;
    let benchmark: number | null = known && spyNow != null ? 0 : null;
    for (const o of known ? buys : []) {
      const then = closeOn(spy, o.submittedAt.slice(0, 10));
      benchmark = benchmark == null || then == null ? null : benchmark + ((o.filledQty * o.filledAvgPrice!) / then) * spyNow!;
    }
    return {
      symbol: p.symbol, source: "account" as const, currency: "USD" as const, qty: p.qty, cost, value: p.marketValue,
      gain: p.marketValue - cost, gainPct: cost ? (p.marketValue / cost - 1) * 100 : null,
      since, days: daysSince(since, now), benchmark,
    };
  });
}

export interface Total {
  currency: Currency;
  cost: number;
  value: number;
  gain: number;
  gainPct: number | null;
  /** Gain minus what the S&P 500 would have gained, over holdings where that is known. */
  versusMarket: number | null;
  compared: number;
  count: number;
  /** Holdings left out because there is no current price for them. */
  unpriced: number;
}

export function totals(holdings: Holding[]): Total[] {
  return (["USD", "EUR"] as const).flatMap((currency) => {
    const all = holdings.filter((h) => h.currency === currency);
    if (!all.length) return [];
    const priced = all.filter((h) => h.value != null);
    const cost = priced.reduce((a, h) => a + h.cost, 0);
    const value = priced.reduce((a, h) => a + h.value!, 0);
    const compared = priced.filter((h) => h.benchmark != null);
    return [{
      currency, cost, value, gain: value - cost, gainPct: cost ? (value / cost - 1) * 100 : null,
      versusMarket: compared.length ? compared.reduce((a, h) => a + h.value! - h.benchmark!, 0) : null,
      compared: compared.length, count: priced.length, unpriced: all.length - priced.length,
    }];
  });
}

export function heldFor(days: number | null): string {
  if (days == null) return "—";
  if (days < 14) return days === 1 ? "1 day" : `${days} days`;
  if (days < 61) return `${Math.round(days / 7)} weeks`;
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${(days / 365.25).toFixed(1)} years`;
}

/** Reads saved purchases and drops anything damaged instead of breaking the page. */
export function parseLots(raw: string | null): Lot[] {
  try {
    const list = JSON.parse(raw ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter((l) => l && typeof l.id === "string" && typeof l.symbol === "string" && typeof l.name === "string" && checkLot(l) === null);
  } catch {
    return [];
  }
}
