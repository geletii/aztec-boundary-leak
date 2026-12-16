import { useEffect, useState } from 'react';
import { formatAmount } from './lib/core';
import type { PortalSnapshot, Snapshot } from './lib/snapshot';
import './styles.css';

// Snapshot is fetched from public/snapshot.json (written by scripts/index.ts)
// instead of being bundled into the JS, keeping the initial bundle small.

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
const num = (v: number | null) => (v === null ? '—' : String(v));
const dateOf = (iso: string) => iso.slice(0, 10);

function easClass(eas: number): string {
  if (eas === 0) return 'eas-none';
  if (eas === 1) return 'eas-1';
  if (eas === 2) return 'eas-2';
  if (eas <= 10) return 'eas-mid';
  return 'eas-high';
}

function Histogram({ portal }: { portal: PortalSnapshot }) {
  const entries = Object.entries(portal.histogram).filter(([, c]) => c > 0);
  const max = Math.max(1, ...entries.map(([, c]) => c));
  if (!entries.length) return <p className="muted">No withdrawals in window.</p>;
  return (
    <div className="hist">
      {entries.map(([label, count]) => (
        <div className="hist-row" key={label} title={`${count} withdrawals`}>
          <span className="hist-label">EAS {label}</span>
          <div className="hist-bar-wrap">
            <div
              className={`hist-bar ${label === '1' ? 'danger' : label === '0' ? 'none' : ''}`}
              style={{ width: `${Math.max(3, (count / max) * 100)}%` }}
            />
          </div>
          <span className="hist-count">{count}</span>
        </div>
      ))}
    </div>
  );
}

function DailyChart({ portal }: { portal: PortalSnapshot }) {
  const days = portal.daily;
  const max = Math.max(1, ...days.map((d) => Math.max(d.deposits, d.withdrawals)));
  if (!days.length) return <p className="muted">No activity in window.</p>;
  return (
    <div>
      <div className="daily">
        {days.map((d) => (
          <div
            className="daily-col"
            key={d.date}
            title={`${d.date}: ${d.deposits} deposits, ${d.withdrawals} withdrawals`}
          >
            <div className="daily-pair">
              <div className="daily-bar dep" style={{ height: `${(d.deposits / max) * 100}%` }} />
              <div className="daily-bar wd" style={{ height: `${(d.withdrawals / max) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="legend">
        <span><i className="dot dep" /> deposits</span>
        <span><i className="dot wd" /> withdrawals</span>
        <span className="muted">{days[0].date} → {days[days.length - 1].date}</span>
      </div>
    </div>
  );
}

function TxCheck({ snapshot }: { snapshot: Snapshot }) {
  const [input, setInput] = useState('');
  const [resultTx, setResultTx] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const portalById = new Map(snapshot.portals.map((p) => [p.portalId, p]));
  const example =
    snapshot.checks.find((c) => c.easSingle === 2) ??
    snapshot.checks.find((c) => c.candidateCount === 2) ??
    snapshot.checks[0];
  const check = resultTx
    ? snapshot.checks.find((c) => c.txHash.toLowerCase() === resultTx)
    : undefined;
  const portal = check ? portalById.get(check.portalId) : undefined;

  const run = (hash: string) => {
    const h = hash.trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(h)) {
      setError('Paste a full Ethereum transaction hash (0x followed by 64 hex characters).');
      setResultTx(null);
      return;
    }
    setError(null);
    setResultTx(h);
  };

  return (
    <section className="panel check-panel">
      <h2>Check one withdrawal</h2>
      <p className="muted">
        Paste a withdrawal transaction hash from any indexed portal (Shield, Oxide, Nyx, PrivacyCash).
        We show <strong>how many</strong> deposits could have funded it — never which wallet, and never
        a ranking. Candidate deposits appear as anonymised amount+time options in shuffled order.
        The check runs locally in your browser; nothing is sent anywhere.
      </p>
      <form
        className="check-row"
        onSubmit={(e) => {
          e.preventDefault();
          run(input);
        }}
      >
        <input
          className="check-input"
          placeholder="0x… withdrawal tx hash"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          spellCheck={false}
        />
        <button className="btn primary" type="submit">Check</button>
        {example && (
          <button
            className="btn"
            type="button"
            onClick={() => {
              setInput(example.txHash);
              run(example.txHash);
            }}
          >
            Try an example (2 candidates)
          </button>
        )}
      </form>
      {error && <p className="check-error">{error}</p>}
      {resultTx && !error && !check && (
        <p className="muted">
          Not found in the indexed snapshot — the transaction may belong to a portal/deployment
          outside the indexed window, or not be a portal withdrawal at all.
        </p>
      )}
      {check && portal && (
        <div className="check-result">
          <div className="check-verdict">
            <span className="verdict-big">{check.candidateCount}</span>
            <span>
              candidate deposit{check.candidateCount === 1 ? '' : 's'} could have funded this withdrawal
              <span className="muted">
                {' '}· {portal.product} {portal.asset} · {dateOf(check.timestamp)} · paid{' '}
                {formatAmount(check.amountNet, portal.decimals)} {portal.symbol}
                {check.eas === 1 ? ' · one of them matches the burned amount exactly' : ''}
                {' '}· active pool at the time: {check.easActive} deposits
              </span>
            </span>
          </div>
          {check.candidateCount > 0 ? (
            <>
              <div className="candidate-grid">
                {check.candidates.map((c, i) => (
                  <div className="candidate" key={i}>
                    <span className="candidate-title">Deposit option {i + 1}</span>
                    <span>{formatAmount(c.amountCredit, portal.decimals)} {portal.symbol} credited</span>
                    <span className="muted">{dateOf(c.timestamp)} · {c.deltaHours} h before</span>
                  </div>
                ))}
              </div>
              <p className="muted small">
                {check.candidateCount} feasible source deposit{check.candidateCount === 1 ? '' : 's'} in total
                {check.candidates.length < check.candidateCount
                  ? ` (showing a shuffled sample of ${check.candidates.length})`
                  : ''}
                . Order carries no ranking, and no candidate is identified as “the” source.
              </p>
            </>
          ) : (
            <p className="muted">
              No single deposit or exact pair covers this burn — it was necessarily funded by an
              aggregation of deposits (or internal transfers) from the active pool of{' '}
              {check.easActive}.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function ComparisonTable({ snapshot }: { snapshot: Snapshot }) {
  const rows = snapshot.portals;
  return (
    <section>
      <h2>All pools compared</h2>
      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Pool</th>
              <th>Deposits</th>
              <th>Withdrawals</th>
              <th>Deposits / active day</th>
              <th>Median feasible set</th>
              <th>Exact EAS=1</th>
              <th>Round-trip fee</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => {
              const spanDays = Math.max(1, p.daily.length);
              const depFee = p.depositFeeBps ?? p.feeBps;
              const wdFee = p.withdrawFeeBps ?? p.feeBps;
              return (
                <tr key={p.portalId}>
                  <td>{p.product} · {p.asset}{p.product === 'PrivacyCash' ? ' †' : ''}</td>
                  <td>{p.deposits}</td>
                  <td>{p.withdrawals}</td>
                  <td>{p.deposits ? (p.deposits / spanDays).toFixed(1) : '—'}</td>
                  <td>{num(p.medianEasSingle)}</td>
                  <td>{pct(p.pctEas1)}</td>
                  <td className="muted">{((depFee + wdFee) / 100).toFixed(2)}%</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="muted small">
          “Deposits / active day” normalises by each pool’s observed activity span, so a May-launched
          pool and a November-launched pool are compared fairly. † PrivacyCash is a competing privacy
          pool on Ethereum — not an Aztec product — included as an external reference and measured on
          the same matcher; Aztec portals are Shield, Oxide and Nyx.
        </p>
      </div>
    </section>
  );
}

export default function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${import.meta.env.BASE_URL}snapshot.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => {
        if (!cancelled) setSnapshot(d as Snapshot);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!snapshot) {
    return (
      <div className="shell">
        <header className="top">
          <div className="brand">
            <span className="logo">◐</span>
            <div>
              <strong>PortalScope</strong>
              <span className="muted"> Aztec boundary leakage analyzer</span>
            </div>
          </div>
        </header>
        <section className="panel">
          {loadError ? (
            <>
              <h2>Could not load snapshot.json ({loadError})</h2>
              <p className="muted">
                Run <code>npm run index:fixture</code> locally, or reload the page.
              </p>
              <button className="btn primary" onClick={() => window.location.reload()}>
                Retry
              </button>
            </>
          ) : (
            <p className="muted">Loading snapshot…</p>
          )}
        </section>
      </div>
    );
  }

  const live = snapshot.portals.filter((p) => p.status === 'live');
  const selected =
    live.find((p) => p.portalId === selectedId) ??
    live.find((p) => p.withdrawals > 0) ??
    live[0];

  const recent = snapshot.withdrawals
    .filter((w) => !selected || w.portalId === selected.portalId)
    .slice(0, 25);

  const t = snapshot.totals;
  // Segmented headline stats — no pooled median across heterogeneous pools:
  // Aztec small portals (Shield+Nyx) and PrivacyCash Ethereum are shown side by side;
  // Oxide is context only (its large DAI pool would dominate any pooled median).
  const segStats = (prefixes: string[]) => {
    const cs = snapshot.checks.filter((c) => prefixes.some((p) => c.portalId.startsWith(p)));
    const n = cs.length;
    const median = (key: 'easSingle' | 'easActive') => {
      const v = cs.map((c) => c[key]).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : null;
    };
    return {
      n,
      pct12: n ? cs.filter((c) => c.candidateCount >= 1 && c.candidateCount <= 2).length / n : null,
      pctEq1: n ? cs.filter((c) => c.candidateCount === 1).length / n : null,
      pct0: n ? cs.filter((c) => c.candidateCount === 0).length / n : null,
      medSingle: median('easSingle'),
      medActive: median('easActive'),
    };
  };
  const aztecSmall = segStats(['shield-', 'nyx-']);
  const privacycash = segStats(['privacycash-']);
  const oxideSeg = segStats(['oxide-']);

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">
          <span className="logo">◐</span>
          <div>
            <strong>PortalScope</strong>
            <span className="muted"> Aztec boundary leakage analyzer</span>
          </div>
        </div>
        <span className={`badge ${snapshot.source === 'live' ? 'live' : 'fixture'}`}>
          {snapshot.source === 'live' ? `live · ${snapshot.windowDays}d window` : 'demo fixture data'}
        </span>
      </header>

      <section className="hero">
        <h1>Private inside. Measurable at the border.</h1>
        <p>
          Aztec hides amounts inside L2 — but every deposit and withdrawal crosses a public L1 portal.
          For products like <strong>Shield</strong>, <strong>Oxide / zk.money</strong> and <strong>Nyx</strong> each portal is its
          own tiny anonymity pool. We join deposits → withdrawals by exact L2-credited amount and time,
          and report the <em>effective anonymity set</em> (EAS): how many deposits could have funded each withdrawal.{' '}
          <strong>PrivacyCash is not an Aztec product</strong> — it is a competing privacy pool on Ethereum,
          included here as an external reference and measured with the very same matcher.
        </p>
        <div className="hero-stats">
          <div className="stat danger">
            <span className="stat-num">{pct(aztecSmall.pct12)}</span>
            <span className="stat-label">
              of Shield+Nyx withdrawals had 1–2 candidate deposits (n={aztecSmall.n};{' '}
              {pct(aztecSmall.pctEq1)} exactly one)
            </span>
          </div>
          <div className="stat">
            <span className="stat-num">{num(aztecSmall.medSingle)}</span>
            <span className="stat-label">
              median feasible set · Aztec small portals (median active pool {num(aztecSmall.medActive)})
            </span>
          </div>
          <div className="stat danger">
            <span className="stat-num">{pct(privacycash.pct12)}</span>
            <span className="stat-label">
              of PrivacyCash (Ethereum, external reference) withdrawals had 1–2 candidates (n=
              {privacycash.n.toLocaleString()}; {pct(privacycash.pctEq1)} exactly one)
            </span>
          </div>
          <div className="stat">
            <span className="stat-num">{num(privacycash.medSingle)}</span>
            <span className="stat-label">
              median feasible set · PrivacyCash Ethereum, non-Aztec reference (median active pool{' '}
              {num(privacycash.medActive)})
            </span>
          </div>
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          Oxide is excluded from the headline: with {oxideSeg.n.toLocaleString()} withdrawals, a median
          feasible set of {num(oxideSeg.medSingle)} and only {pct(oxideSeg.pct12)} at 1–2 candidates, its
          large DAI pool would dominate any pooled median — see its pool cards below. Zero-candidate
          (aggregation-only) withdrawals: Aztec small {pct(aztecSmall.pct0)}, PrivacyCash{' '}
          {pct(privacycash.pct0)}. Totals: {t.withdrawals.toLocaleString()} withdrawals /{' '}
          {t.deposits.toLocaleString()} deposits across{' '}
          {snapshot.portals.filter((p) => p.withdrawals > 0).length} live pools.
        </p>
        {snapshot.source === 'fixture' && (
          <p className="fixture-note">
            ⚠ Demo snapshot generated from synthetic flows by the same matcher — run{' '}
            <code>npm run index -- --product shield</code> for live mainnet data.
          </p>
        )}
      </section>

      <TxCheck snapshot={snapshot} />

      <section>
        <h2>Portal pools</h2>
        <div className="cards">
          {live.map((p) => (
            <button
              key={p.portalId}
              className={`card ${selected?.portalId === p.portalId ? 'active' : ''}`}
              onClick={() => setSelectedId(p.portalId)}
            >
              <span className="card-title">{p.product} · {p.asset}</span>
              <span className="card-sub muted">{p.deployment}</span>
              {p.product === 'PrivacyCash' && (
                <span className="badge planned-badge">external reference · not Aztec</span>
              )}
              <span className="card-row"><span>deposits</span><strong>{p.deposits}</strong></span>
              <span className="card-row"><span>withdrawals</span><strong>{p.withdrawals}</strong></span>
              <span className="card-row">
                <span>median feasible set</span>
                <strong className={p.medianEasSingle !== null && p.medianEasSingle <= 2 ? 'warn' : ''}>{num(p.medianEasSingle)}</strong>
              </span>
              <span className="card-row">
                <span>exact EAS=1 share</span>
                <strong className={p.pctEas1 !== null && p.pctEas1 >= 0.5 ? 'warn' : ''}>{pct(p.pctEas1)}</strong>
              </span>
              <span className="card-row">
                <span>single-source share</span>
                <strong className={p.pctEasSingle1 !== null && p.pctEasSingle1 >= 0.5 ? 'warn' : ''}>{pct(p.pctEasSingle1)}</strong>
              </span>
            </button>
          ))}
          {snapshot.planned.map((p) => (
            <div className="card planned" key={p.id}>
              <span className="card-title">{p.product}</span>
              <span	className="card-sub muted">{p.assets}</span>
              <span className="badge planned-badge">planned adapter</span>
              <p className="card-note">{p.notes}</p>
            </div>
          ))}
        </div>
      </section>

      {selected && (
        <section className="detail">
          <div className="detail-head">
            <h2>{selected.product} — {selected.asset}</h2>
            {selected.product === 'PrivacyCash' && (
              <span className="badge fixture">external reference — not an Aztec product</span>
            )}
            <span className="muted">
              fee {selected.feeBps / 100}% each way · portal{' '}
              <a href={`https://etherscan.io/address/${selected.portal}`} target="_blank" rel="noreferrer">
                {selected.portal.slice(0, 10)}…{selected.portal.slice(-6)}
              </a>
              {selected.enrichedExits ? (
                <span className="badge live" style={{ marginLeft: 10 }}>
                  L2 exits located: {selected.enrichedExits}/{selected.withdrawals}
                </span>
              ) : null}
            </span>
          </div>

          <div className="detail-grid">
            <div className="panel">
              <h3>Exact-amount anonymity set per withdrawal</h3>
              <Histogram portal={selected} />
              <p className="muted small">
                EAS=1 (red) means exactly one earlier untouched deposit matches the burned amount
                exactly. Most real withdrawals aggregate or partially spend deposits inside L2, so
                read the <strong>feasible</strong> columns in the table below too: deposits whose
                remaining flow balance could sole-fund the burn are the practical anonymity set.
                Internal transfers can only widen the true set — treat these as lower bounds on
                linkability, not proof of identity.
              </p>
            </div>
            <div className="panel">
              <h3>Daily flow</h3>
              <DailyChart portal={selected} />
              <p className="muted small">
                Unique-credit share: <strong>{pct(selected.uniqueCreditShare)}</strong> of credited
                amounts occur once in the window. Fewer same-amount neighbours → smaller pools.
              </p>
            </div>
          </div>

          {selected.notes && <p className="notes muted">Adapter notes: {selected.notes}</p>}

          <div className="panel">
            <h3>Recent withdrawals</h3>
            {recent.length === 0 ? (
              <p className="muted">No withdrawals for this portal in the snapshot.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Date (UTC)</th>
                    <th>L2 exit (UTC)</th>
                    <th>Asset</th>
                    <th>Paid out (net)</th>
                    <th>Burned on L2</th>
                    <th>Exact EAS</th>
                    <th>Feasible sources</th>
                    <th>Exact pairs</th>
                    <th>Active pool</th>
                    <th>Nearest candidate</th>
                    <th>Match</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((w) => (
                    <tr key={w.id}>
                      <td>{dateOf(w.timestamp)}</td>
                      <td className="muted">{w.l2Timestamp ? w.l2Timestamp.slice(0, 16).replace('T', ' ') : '—'}</td>
                      <td>{w.symbol}</td>
                      <td>{formatAmount(w.amountNet, w.decimals)}</td>
                      <td>
                        {formatAmount(w.amountBurn, w.decimals)}
                        {w.amountBurnEstimated && <span className="muted" title="Burn amount inverted from net payout (no calldata)"> ≈</span>}
                      </td>
                      <td><span className={`chip ${easClass(w.eas)}`}>{w.eas}</span></td>
                      <td><span className={`chip ${easClass(w.easSingle)}`}>{w.easSingle}</span></td>
                      <td className="muted">{w.easPair}</td>
                      <td className="muted">{w.easActive}</td>
                      <td>{w.nearestDeltaHours === null ? '—' : `${w.nearestDeltaHours.toFixed(1)} h earlier`}</td>
                      <td className="muted">{w.kind}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="muted small">
              Aggregates only: the public dashboard never prints candidate pairs. Run the open-source
              CLI locally (<code>npm run index</code>) to inspect full candidate sets on your own data.
            </p>
          </div>
        </section>
      )}

      <ComparisonTable snapshot={snapshot} />

      <section className="method">
        <h2>How it works</h2>
        <div className="method-grid">
          <div className="panel">
            <h3>1 · Index L1 crossings</h3>
            <p>
              Token transfers into/out of each portal contract, grouped by transaction. Shield deposit
              events add the exact fee and claim mode; Shield withdrawals are read from{' '}
              <code>withdraw()</code> calldata (gross burn, epoch, leaf index).
            </p>
          </div>
          <div className="panel">
            <h3>2 · Convert to L2 amounts</h3>
            <p>
              Deposits are compared at their <em>credited</em> amount (gross − portal fee) and
              withdrawals at their <em>burned</em> amount — so a fee-charging portal does not hide
              round-trips behind arithmetic.
            </p>
          </div>
          <div className="panel">
            <h3>3 · Flow-match &amp; count</h3>
            <p>
              Deposits become flow lots with remaining balances. Per withdrawal we count three
              tiers: untouched deposits matching the burn exactly, deposits that could sole-fund
              it from their remaining balance, and the whole active pool. Exact lots are spent
              whole; other withdrawals draw down oldest lots first (splits allowed).
            </p>
          </div>
        </div>
        <div className="panel">
          <h3>Limitations — read before quoting numbers</h3>
          <ul>
            <li>PrivacyCash (Ethereum) is not an Aztec product: it is a competing privacy pool included as an external reference, measured with the identical matcher so the Aztec numbers can be compared against a mature Ethereum-native pool.</li>
            <li>Private internal transfers, splits and merges widen the true anonymity set beyond exact-amount matching; EAS here is a lower bound. Note transfers happen only inside one product's token silo (Oxide notes stay Oxide, Nyx stays Nyx, Shield cUSDC stays cUSDC) — moving between products requires a new observable L1 deposit, which is exactly the boundary measured here.</li>
            <li>Where enriched from an Aztec node, candidate eligibility uses the exact L2 exit block/time instead of the later L1 payout — Shield withdrawals only for now.</li>
            <li>Upstream funding legs (Oxide stealth addresses, Nyx receiver addresses, Shield router fuel swaps) are not joined yet — they can only narrow sets further.</li>
            <li>Executor-mediated Oxide payouts are approximated from portal transfers.</li>
            <li>Fees are read as currently configured; historical fee changes are not replayed.</li>
            <li>Pools reset at every rollup/deployment upgrade; shards never mix deployments.</li>
          </ul>
          <p className="muted small">
            Defensive measurement on public chain data. Findings are reported to product teams
            (responsible disclosure) before public release. No candidate identities are published here.
            Snapshot generated {snapshot.generatedAt.slice(0, 10)} · blocks {snapshot.fromBlock.toLocaleString()}–
            {snapshot.toBlock.toLocaleString()} · data sources: official Shield contracts page, Oxide bridges manifest.
          </p>
        </div>
      </section>

      <footer className="foot muted">
        PortalScope · open-source · <span>Aztec is alpha software — small pools today may grow; measure, don't assume.</span>
      </footer>
    </div>
  );
}
