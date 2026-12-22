import { useState } from "react";
import { Empty, Loading, NewsList, Search, SymbolLink } from "../components/common.tsx";
import { useAsync, useEnv } from "../hooks.tsx";
import { api, envLabel, isDemo } from "../lib/api.ts";
import { barsCached } from "../lib/cache.ts";
import { errorText, pct, qty, tone } from "../lib/format.ts";
import { analyze } from "../lib/insights.ts";
import { checkLot, currencyOf, fromAccount, fromLots, heldFor, type Lot, parseLots, totals } from "../lib/investing.ts";
import { parseSummary, readRevolut, type RevolutSummary } from "../lib/revolut.ts";
import type { Asset, Quote } from "../lib/types.ts";

// Read-only on purpose: this page never calls anything that places, changes or cancels an order.

// Practice purchases are kept apart, so made-up prices never mix with what you really own.
const KEY = isDemo ? "investment.lots.practice" : "investment.lots";
const REVOLUT_KEY = isDemo ? "investment.revolut.practice" : "investment.revolut";
// Real holdings with made-up prices would show made-up gains, so statements need a real mode.
const canImport = !isDemo || import.meta.env.DEV;
const readSummary = () => {
  try {
    return parseSummary(localStorage.getItem(REVOLUT_KEY));
  } catch {
    return null;
  }
};
const readLots = () => {
  try {
    return parseLots(localStorage.getItem(KEY));
  } catch {
    return [];
  }
};

const money = (n: number | null, currency: string) =>
  n == null ? "—" : n.toLocaleString("en-US", { style: "currency", currency });
const change = (n: number, currency: string) => `${n >= 0 ? "+" : "−"}${money(Math.abs(n), currency)}`;
const today = () => new Date().toLocaleDateString("en-CA");

function AddPurchase({ onAdd }: { onAdd: (lot: Lot) => string | null }) {
  const [asset, setAsset] = useState<Asset | null>(null);
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [price, setPrice] = useState("");
  const [fees, setFees] = useState("");
  const [error, setError] = useState<string | null>(null);
  const number = (text: string) => Number(text.trim().replace(",", "."));
  const currency = asset ? currencyOf(asset.symbol) : null;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const lot = {
      symbol: asset?.symbol ?? "", name: asset?.name ?? "", date,
      qty: number(amount), price: number(price), fees: fees.trim() ? number(fees) : 0,
    };
    const problem = checkLot(lot) ?? onAdd({ ...lot, id: crypto.randomUUID() });
    setError(problem);
    if (problem) return;
    setAsset(null);
    setDate("");
    setAmount("");
    setPrice("");
    setFees("");
  };

  return (
    <details className="add-lot">
      <summary>Add something you own at another broker</summary>
      <form onSubmit={submit}>
        <div className="field">
          {asset
            ? <span>{asset.name} ({asset.symbol}) <button type="button" className="link" onClick={() => setAsset(null)}>Change</button></span>
            : <Search onPick={setAsset} placeholder="Which stock or fund?" />}
        </div>
        <div className="form-grid">
          <label>Bought on<input type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label>How many<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
          <label>Price for one{currency ? ` (${currency})` : ""}<input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
          <label>Fees (optional)<input inputMode="decimal" value={fees} onChange={(e) => setFees(e.target.value)} /></label>
        </div>
        {error && <p className="error">{error}</p>}
        <button className="primary">Add</button>
        <p className="note">This only records it here, in this browser. It never buys or sells anything.</p>
      </form>
    </details>
  );
}

function Revolut({ summary, onLoad, onClear }: { summary: RevolutSummary | null; onLoad: (text: string) => string | null; onClear: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const pick = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    if (/\.(xlsx?|pdf)$/i.test(file.name)) return setError("Choose the CSV file. Excel and PDF files cannot be read here.");
    if (file.size > 5_000_000) return setError("This file is too big to be a Revolut statement.");
    try {
      setError(onLoad(await file.text()));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const both = (a: RevolutSummary["realized"]) => (["USD", "EUR"] as const).filter((c) => a[c] != null).map((c) => change(a[c]!, c)).join(" and ") || "none";
  return (
    <section className="card">
      <div className="card-head">
        <h3>Revolut</h3>
        {canImport && <label className="button">{summary ? "Load a newer statement" : "Load your statement"}<input type="file" accept=".csv,.tsv,.txt,text/csv" className="file-hidden" onChange={(e) => pick(e.target)} /></label>}
      </div>
      {!canImport && <p className="muted">Switch to Paper or Real money at the top to load your statement.</p>}
      {canImport && !summary && (
        <p className="muted">In the Revolut app: Invest, More, Statements, then the account statement for stocks. Pick all time and CSV.</p>
      )}
      {summary && (
        <p>
          Up to date until {summary.to}. Profit on shares you sold: <b>{both(summary.realized)}</b>. Dividends: <b>{both(summary.dividends)}</b>.{" "}
          <button className="link" onClick={onClear}>Remove</button>
        </p>
      )}
      {summary?.warnings.map((w) => <p key={w} className="note">{w}</p>)}
      {error && <p className="error">{error}</p>}
      <p className="note">The file is read in this browser and never uploaded. Loading a new one replaces the old one.</p>
    </section>
  );
}

export function Investing() {
  const { env } = useEnv();
  const [lots, setLots] = useState<Lot[]>(readLots);
  const [revolut, setRevolut] = useState<RevolutSummary | null>(readSummary);
  const positions = useAsync(() => api.positions(env), [env], 60_000);
  const orders = useAsync(() => api.orders(env).catch(() => []), [env]);
  const watch = useAsync(() => api.watchlist(), []);
  const spy = useAsync(() => barsCached("SPY", "1Day", 1000), []);

  const lotSymbols = [...new Set(lots.map((l) => l.symbol))];
  const followed = [...new Set([...(positions.data ?? []).map((p) => p.symbol), ...lotSymbols, ...(watch.data ?? []).map((w) => w.symbol)])].slice(0, 25);
  const quotes = useAsync(async () => {
    // European prices come from another source with a daily limit. One failing must not hide the rest.
    const eu = lotSymbols.filter((s) => currencyOf(s) === "EUR");
    const us = lotSymbols.filter((s) => currencyOf(s) === "USD");
    const parts = await Promise.all([api.quotes(us), ...eu.map((s) => api.quotes([s]).catch(() => ({}) as Record<string, Quote>))]);
    return Object.assign({}, ...parts) as Record<string, Quote>;
  }, [lotSymbols.join(",")], 60_000);
  const research = useAsync(
    () =>
      Promise.all(followed.map(async (symbol) => {
        const [bars, company] = await Promise.all([
          Promise.resolve().then(() => barsCached(symbol, "1Day", symbol.includes("/") ? 366 : 260)).catch(() => []),
          api.company(symbol).catch(() => null),
        ]);
        return { symbol, insights: analyze(bars, symbol.includes("/")), company };
      })),
    [followed.join(",")],
  );
  const news = useAsync(() => (followed.length ? api.news(followed.slice(0, 20), 8) : Promise.resolve([])), [followed.join(",")]);

  const save = (next: Lot[]): string | null => {
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch (e) {
      return `Could not save: ${errorText(e)}`;
    }
    setLots(next);
    return null;
  };

  const loadRevolut = (text: string): string | null => {
    const { lots: fresh, summary } = readRevolut(text);
    const problem = save([...lots.filter((l) => l.source !== "revolut"), ...fresh]);
    if (problem) return problem;
    try {
      localStorage.setItem(REVOLUT_KEY, JSON.stringify(summary));
    } catch { /* the holdings are saved, only the summary is lost */ }
    setRevolut(summary);
    return null;
  };
  const clearRevolut = () => {
    if (save(lots.filter((l) => l.source !== "revolut"))) return;
    try {
      localStorage.removeItem(REVOLUT_KEY);
    } catch { /* ignore */ }
    setRevolut(null);
  };
  const manual = lots.filter((l) => l.source !== "revolut");

  const prices = Object.fromEntries(Object.entries(quotes.data ?? {}).map(([s, q]) => [s, q.price]));
  const holdings = [
    ...fromAccount(positions.data ?? [], orders.data ?? [], spy.data ?? []),
    ...fromLots(lots, prices, spy.data ?? []),
  ].sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const sums = totals(holdings);

  return (
    <>
      <h1>Investing <span className={`badge ${isDemo ? "demo" : env}`}>{envLabel(env)}</span></h1>
      {positions.error && <p className="error">{positions.error}</p>}
      {quotes.error && <p className="error">{quotes.error}</p>}

      {sums.map((t) => (
        <div className="tiles" key={t.currency}>
          <div className="tile"><small>Worth now</small><b>{t.count ? money(t.value, t.currency) : "—"}</b></div>
          <div className="tile"><small>You put in</small><b>{t.count ? money(t.cost, t.currency) : "—"}</b></div>
          <div className="tile"><small>Gain / loss</small><b className={tone(t.gain)}>{t.count ? change(t.gain, t.currency) : "—"}</b><small>{pct(t.gainPct)}</small></div>
          <div className="tile">
            <small>Against the S&P 500</small>
            <b className={tone(t.versusMarket ?? 0)}>{t.versusMarket == null ? "—" : change(t.versusMarket, t.currency)}</b>
            <small>
              {t.versusMarket == null
                ? t.currency === "EUR" ? "Not compared for euro shares" : "Needs the purchase dates"
                : t.compared < t.count ? `For ${t.compared} of ${t.count} holdings` : "Same money, same days"}
            </small>
          </div>
          {t.unpriced > 0 && <p className="note">{t.unpriced} without a current price, left out of these totals.</p>}
        </div>
      ))}

      <section className="card">
        <div className="card-head"><h3>What you own</h3></div>
        {!positions.data && !positions.error && !lots.length ? <Loading /> : holdings.length === 0
          ? <Empty>Nothing here yet. Load your Revolut statement below.</Empty>
          : (
            <div className="scroll-x">
              <table>
                <thead>
                  <tr>
                    <th>Symbol</th><th>Held for</th><th className="num">Quantity</th><th className="num">Put in</th>
                    <th className="num">Worth now</th><th className="num">Gain / loss</th>{sums.length === 1 && <th className="num">Share</th>}
                  </tr>
                </thead>
                <tbody>
                  {holdings.map((h) => (
                      <tr key={h.source + h.symbol}>
                        <td><SymbolLink symbol={h.symbol} />{h.source !== "account" && <small className="muted"> {h.source === "revolut" ? "Revolut" : "other broker"}</small>}</td>
                        <td title={h.since ? `First bought ${h.since}` : "Purchase date not known"}>{heldFor(h.days)}</td>
                        <td className="num">{qty(h.qty)}</td>
                        <td className="num">{money(h.cost, h.currency)}</td>
                        <td className="num">{money(h.value, h.currency)}</td>
                        <td className={`num ${tone(h.gain ?? 0)}`}>{h.gain == null ? "—" : change(h.gain, h.currency)} <small>{pct(h.gainPct)}</small></td>
                        {sums.length === 1 && <td className="num">{h.value != null && sums[0].value ? `${((h.value / sums[0].value) * 100).toFixed(0)}%` : "—"}</td>}
                      </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        <AddPurchase onAdd={(lot) => save([...lots, lot])} />
        {manual.length > 0 && (
          <details className="add-lot">
            <summary>Purchases you added ({manual.length})</summary>
            <ul className="rows">
              {[...manual].sort((a, b) => b.date.localeCompare(a.date)).map((l) => (
                <li key={l.id}>
                  <div className="grow">
                    <b>{l.symbol}</b>
                    <small className="muted">{l.date}, {qty(l.qty)} at {money(l.price, currencyOf(l.symbol) ?? "USD")}</small>
                  </div>
                  <button className="link" onClick={() => save(lots.filter((x) => x.id !== l.id))}>Remove</button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="note">Gains leave out dividends, taxes and exchange rates, so your broker's figure can differ.</p>
      </section>

      <Revolut summary={revolut} onLoad={loadRevolut} onClear={clearRevolut} />

      <section className="card">
        <div className="card-head"><h3>What you own and follow</h3></div>
        {!followed.length ? <Empty>Add stocks to your watchlist under Markets to follow them here.</Empty> : !research.data
          ? <Loading error={research.error} />
          : (
            <div className="scroll-x">
              <table>
                <thead>
                  <tr>
                    <th>Symbol</th><th className="num">1 month</th><th className="num">1 year</th><th className="num">Below its high</th>
                    <th>Price swings</th><th className="num">P/E</th><th className="num">Profit margin</th><th>Next earnings</th>
                  </tr>
                </thead>
                <tbody>
                  {research.data.map(({ symbol, insights, company }) => {
                    const past = (label: string) => insights?.returns.find((r) => r.label === label)?.value ?? null;
                    return (
                      <tr key={symbol}>
                        <td><SymbolLink symbol={symbol} /></td>
                        <td className={`num ${tone(past("1 month") ?? 0)}`}>{pct(past("1 month"))}</td>
                        <td className={`num ${tone(past("1 year") ?? 0)}`}>{pct(past("1 year"))}</td>
                        <td className="num">{insights ? `${Math.abs(insights.fromHighPct).toFixed(1)}%` : "—"}</td>
                        <td>{insights?.risk ?? "—"}</td>
                        <td className="num">{company?.pe != null ? company.pe.toFixed(1) : "—"}</td>
                        <td className="num">{company?.profitMargin != null ? `${company.profitMargin.toFixed(1)}%` : "—"}</td>
                        <td>{company?.nextEarnings ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        <p className="note">These numbers describe the past. They are not a prediction or advice.</p>
      </section>

      <section className="card">
        <div className="card-head"><h3>News about them</h3></div>
        {news.data ? <NewsList items={news.data} /> : <Loading error={news.error} />}
      </section>
    </>
  );
}
