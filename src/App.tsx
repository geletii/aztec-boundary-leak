import { useMemo, useState } from 'react';
import { formatAmount } from './lib/core';
import type { PortalSnapshot, Snapshot } from './lib/snapshot';
// Bundled at build time from src/data/snapshot.json (written by scripts/index.ts).
import snapshotData from './data/snapshot.json';
import './styles.css';

const snapshot = snapshotData as unknown as Snapshot;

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

export default function App() {
  const live = snapshot.portals.filter((p) => p.status === 'live');
  const [selectedId, setSelectedId] = useState(
    () => live.find((p) => p.withdrawals > 0)?.portalId ?? live[0]?.portalId ?? '',
  );
  const selected = live.find((p) => p.portalId === selectedId) ?? live[0];

  const recent = useMemo(
    () => snapshot.withdrawals.filter((w) => !selected || w.portalId === selected.portalId).slice(0, 25),
    [selected],
  );

  const t = snapshot.totals;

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
          and report the <em>effective anonymity set</em> (EAS): how many deposits could have funded each withdrawal.
        </p>
        <div className="hero-stats">
          <div className="stat">
            <span className="stat-num">{t.withdrawals}</span>
            <span className="stat-label">withdrawals analysed</span>
          </div>
          <div className="stat danger">
            <span className="stat-num">{pct(t.pctExact1OfAll)}</span>
            <span className="stat-label">exact-amount unique (EAS=1)</span>
          </div>
          <div className="stat danger">
            <span className="stat-num">{pct(t.pctSingle1OfAll)}</span>
            <span className="stat-label">single feasible source</span>
          </div>
          <div className="stat">
            <span className="stat-num">{num(t.medianEasSingle)}</span>
            <span className="stat-label">median feasible anonymity set</span>
          </div>
          <div className="stat">
            <span className="stat-num">{t.deposits}</span>
            <span className="stat-label">deposits observed</span>
          </div>
        </div>
        {snapshot.source === 'fixture' && (
          <p className="fixture-note">
            ⚠ Demo snapshot generated from synthetic flows by the same matcher — run{' '}
            <code>npm run index -- --product shield</code> for live mainnet data.
          </p>
        )}
      </section>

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
            <span className="muted">
              fee {selected.feeBps / 100}% each way · portal{' '}
              <a href={`https://etherscan.io/address/${selected.portal}`} target="_blank" rel="noreferrer">
                {selected.portal.slice(0, 10)}…{selected.portal.slice(-6)}
              </a>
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
                    <th>Asset</th>
                    <th>Paid out (net)</th>
                    <th>Burned on L2</th>
                    <th>Exact EAS</th>
                    <th>Feasible sources</th>
                    <th>Active pool</th>
                    <th>Nearest candidate</th>
                    <th>Match</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((w) => (
                    <tr key={w.id}>
                      <td>{dateOf(w.timestamp)}</td>
                      <td>{w.symbol}</td>
                      <td>{formatAmount(w.amountNet, w.decimals)}</td>
                      <td>
                        {formatAmount(w.amountBurn, w.decimals)}
                        {w.amountBurnEstimated && <span className="muted" title="Burn amount inverted from net payout (no calldata)"> ≈</span>}
                      </td>
                      <td><span className={`chip ${easClass(w.eas)}`}>{w.eas}</span></td>
                      <td><span className={`chip ${easClass(w.easSingle)}`}>{w.easSingle}</span></td>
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
            <li>Private internal transfers, splits and merges widen the true anonymity set beyond exact-amount matching; EAS here is a lower bound.</li>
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
