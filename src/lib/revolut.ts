// Reads the "Account statement" Revolut exports for stocks (CSV). Everything happens in the
// browser: the file is never uploaded. When something does not add up the import stops, because
// a wrong holding is worse than a missing one.
import { currencyOf, type Currency, type Lot } from "./investing.ts";

export interface RevolutSummary {
  importedAt: string;
  from: string;
  to: string;
  trades: number;
  /** Profit or loss on what was already sold, per currency. */
  realized: Partial<Record<Currency, number>>;
  dividends: Partial<Record<Currency, number>>;
  warnings: string[];
}

function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') cell += line[++i];
      else quoted = !quoted;
    } else if (c === sep && !quoted) {
      out.push(cell.trim());
      cell = "";
    } else cell += c;
  }
  out.push(cell.trim());
  return out;
}

/** "USD 1,234.56", "$12.30", "-5", "1.234,56 €" → a number. A lone comma is a decimal unless it splits thousands. */
export function amount(text: string): number {
  let s = text.replace(/\u2212/g, "-").replace(/[^0-9.,-]/g, "");
  if (!/\d/.test(s)) return Number.NaN;
  const dot = s.lastIndexOf(".");
  const comma = s.lastIndexOf(",");
  if (dot >= 0 && comma >= 0) s = dot > comma ? s.replace(/,/g, "") : s.replace(/\./g, "").replace(",", ".");
  else if (comma >= 0) s = /^-?[1-9]\d{0,2}(,\d{3})+$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  return Number(s);
}

function money(text: string, fallback: string): string {
  if (/USD|\$/.test(text)) return "USD";
  if (/EUR|€/.test(text)) return "EUR";
  return text.match(/[A-Z]{3}/)?.[0] ?? fallback;
}

function isoDate(text: string): string | null {
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];
  const eu = text.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  const d = iso ?? (eu ? `${eu[3]}-${eu[2]}-${eu[1]}` : null);
  return d && !Number.isNaN(Date.parse(d)) ? d : null;
}

interface Row { date: string; order: string; ticker: string; type: string; qty: number; price: number; total: number; currency: string; totalCurrency: string; line: number }

export function readRevolut(text: string, now = new Date()): { lots: Lot[]; summary: RevolutSummary } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim());
  const head = lines[start] ?? "";
  const sep = [",", ";", "\t"].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const names = splitLine(head, sep).map((h) => h.toLowerCase());
  const col = (...options: string[]) => names.findIndex((n) => options.includes(n));
  const at = {
    date: col("date"), ticker: col("ticker", "symbol"), type: col("type"), qty: col("quantity"),
    price: col("price per share"), total: col("total amount"), currency: col("currency"),
  };
  if (Object.values(at).some((i) => i < 0)) {
    throw new Error("This is not the right Revolut file. Export the “Account statement” for stocks as CSV, not the profit and loss one.");
  }

  const rows: Row[] = [];
  lines.slice(start + 1).forEach((l, i) => {
    if (!l.trim()) return;
    const c = splitLine(l, sep);
    const line = start + i + 2;
    const date = isoDate(c[at.date] ?? "");
    if (!date) throw new Error(`Line ${line}: could not read the date.`);
    const base = (c[at.currency] ?? "").toUpperCase();
    rows.push({
      date, order: c[at.date], ticker: (c[at.ticker] ?? "").toUpperCase(), type: (c[at.type] ?? "").toUpperCase(),
      qty: amount(c[at.qty] ?? ""), price: amount(c[at.price] ?? ""), total: amount(c[at.total] ?? ""),
      currency: money(c[at.price] ?? "", base), totalCurrency: money(c[at.total] ?? "", base), line,
    });
  });
  if (!rows.length) throw new Error("There are no rows in this file.");
  // Oldest first. Rows of the same moment keep the order that puts them oldest first in the file.
  // Without a time, a purchase has to come before a sale of the same day.
  const rank = (r: Row) => (/^SELL\b/.test(r.type) ? 1 : 0);
  const newestFirst = rows[0].date > rows[rows.length - 1].date;
  if (newestFirst) rows.reverse();
  rows.sort((a, b) => a.date.localeCompare(b.date) || (/T/.test(a.order) && /T/.test(b.order) ? a.order.localeCompare(b.order) : rank(a) - rank(b)));

  const held = new Map<string, Lot[]>();
  const realized: RevolutSummary["realized"] = {};
  const dividends: RevolutSummary["dividends"] = {};
  const warnings = new Set<string>();
  let trades = 0;
  const add = (to: Partial<Record<Currency, number>>, c: string, n: number) => {
    if (c === "USD" || c === "EUR") to[c] = (to[c] ?? 0) + n;
  };

  for (const r of rows) {
    const buy = /^BUY\b/.test(r.type);
    const sell = /^SELL\b/.test(r.type);
    if (buy || sell) {
      if (r.currency !== "USD" && r.currency !== "EUR") {
        warnings.add(`${r.ticker} trades in ${r.currency}, which this page cannot add up yet. It was left out.`);
        continue;
      }
      if (!r.ticker || !(Math.abs(r.qty) > 0) || !(r.price > 0)) throw new Error(`Line ${r.line}: the quantity or price is missing.`);
      const qty = Math.abs(r.qty);
      const plain = qty * r.price;
      const total = Math.abs(r.total);
      const same = r.totalCurrency === r.currency && total > 0;
      // The total holds the fees too, so it may differ a little. A big gap means a number was misread.
      if (same && Math.abs(total - plain) > Math.max(3, plain * 0.05)) throw new Error(`Line ${r.line}: quantity times price does not match the total. Nothing was imported.`);
      const cash = same ? total : plain;
      trades++;
      // Shares in euros are looked up on Xetra, the German exchange.
      const symbol = r.currency === "EUR" && !/\.[A-Z]{3}$/.test(r.ticker) ? `${r.ticker}.DEX` : r.ticker;
      const lots = held.get(symbol) ?? [];
      held.set(symbol, lots);
      if (buy) {
        lots.push({ id: `revolut-${r.line}`, symbol, name: r.ticker, date: r.date, qty, price: cash / qty, fees: 0, source: "revolut" });
        continue;
      }
      let left = qty;
      let cost = 0;
      while (left > 1e-9 && lots.length) {
        const part = Math.min(left, lots[0].qty);
        cost += part * lots[0].price;
        left -= part;
        lots[0].qty -= part;
        if (lots[0].qty < 1e-9) lots.shift();
      }
      if (left > Math.max(1e-6, qty * 1e-6)) throw new Error(`More ${r.ticker} was sold than bought in this file. Export it again from the day you opened your account.`);
      add(realized, r.currency, cash - cost);
    } else if (/^DIVIDEND/.test(r.type)) {
      if (Number.isFinite(r.total)) add(dividends, r.totalCurrency, r.total);
    } else if (/^STOCK SPLIT/.test(r.type)) {
      // Revolut lists the shares that were added (or taken away) by the split.
      const lots = held.get(r.ticker) ?? held.get(`${r.ticker}.DEX`) ?? [];
      const before = lots.reduce((a, l) => a + l.qty, 0);
      const ratio = (before + r.qty) / before;
      if (!(before > 0) || !(ratio > 0) || !Number.isFinite(ratio)) throw new Error(`Line ${r.line}: could not apply the stock split of ${r.ticker}.`);
      for (const l of lots) {
        l.qty *= ratio;
        l.price /= ratio;
      }
    } else if (r.ticker && !/^(CUSTODY|CASH)|^TRANSFER FROM REVOLUT .* TO REVOLUT /.test(r.type)) {
      warnings.add(`${r.ticker}: “${r.type.toLowerCase()}” is not supported, so check that holding against Revolut.`);
    }
  }
  const lots = [...held.values()].flat().filter((l) => l.qty > 1e-9 && currencyOf(l.symbol));
  return {
    lots,
    summary: { importedAt: now.toISOString(), from: rows[0].date, to: rows[rows.length - 1].date, trades, realized, dividends, warnings: [...warnings] },
  };
}

export function parseSummary(raw: string | null): RevolutSummary | null {
  try {
    const s = JSON.parse(raw ?? "null");
    return s && typeof s.importedAt === "string" && typeof s.to === "string" && s.realized && s.dividends && Array.isArray(s.warnings) ? s : null;
  } catch {
    return null;
  }
}
