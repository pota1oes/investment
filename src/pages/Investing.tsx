import { useState } from "react";
import { Empty, Loading, NewsList, Search, SymbolLink } from "../components/common.tsx";
import { useAsync, useEnv } from "../hooks.tsx";
import { api, envLabel, isDemo } from "../lib/api.ts";
import { barsCached } from "../lib/cache.ts";
import { errorText, pct, qty, tone } from "../lib/format.ts";
import { analyze } from "../lib/insights.ts";
import { checkLot, currencyOf, fromAccount, fromLots, heldFor, type Lot, parseLots, totals } from "../lib/investing.ts";
import type { Asset } from "../lib/types.ts";

// Read-only on purpose: this page never calls anything that places, changes or cancels an order.

// Practice purchases are kept apart, so made-up prices never mix with what you really own.
const KEY = isDemo ? "investment.lots.practice" : "investment.lots";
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

export function Investing() {
  const { env } = useEnv();
  const [lots, setLots] = useState<Lot[]>(readLots);
  const positions = useAsync(() => api.positions(env), [env], 60_000);
  const orders = useAsync(() => api.orders(env).catch(() => []), [env]);
  const watch = useAsync(() => api.watchlist(), []);
  const spy = useAsync(() => barsCached("SPY", "1Day", 1000), []);

  const lotSymbols = [...new Set(lots.map((l) => l.symbol))];
  const followed = [...new Set([...(positions.data ?? []).map((p) => p.symbol), ...lotSymbols, ...(watch.data ?? []).map((w) => w.symbol)])].slice(0, 25);
  const quotes = useAsync(() => api.quotes(lotSymbols), [lotSymbols.join(",")], 60_000);
  const research = useAsync(
    () =>
      Promise.all(followed.map(async (symbol) => {
        const [bars, company] = await Promise.all([
          barsCached(symbol, "1Day", symbol.includes("/") ? 366 : 260).catch(() => []),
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
          <div className="tile"><small>Worth now</small><b>{money(t.value, t.currency)}</b></div>
          <div className="tile"><small>You put in</small><b>{money(t.cost, t.currency)}</b></div>
          <div className="tile"><small>Gain / loss</small><b className={tone(t.gain)}>{change(t.gain, t.currency)}</b><small>{pct(t.gainPct)}</small></div>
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
          ? <Empty>Nothing here yet. Add what you own at another broker below.</Empty>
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
                        <td><SymbolLink symbol={h.symbol} />{h.source === "elsewhere" && <small className="muted"> other broker</small>}</td>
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
        {lots.length > 0 && (
          <details className="add-lot">
            <summary>Purchases you added ({lots.length})</summary>
            <ul className="rows">
              {[...lots].sort((a, b) => b.date.localeCompare(a.date)).map((l) => (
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
