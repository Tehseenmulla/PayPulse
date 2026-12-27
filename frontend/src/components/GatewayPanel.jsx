import { useState } from 'react';
import { getRouting, setGatewayMode } from '../api.js';
import { usePolling } from '../usePolling.js';

const MODES = ['NORMAL', 'SLOW', 'FAIL', 'TIMEOUT', 'DOWN'];

export default function GatewayPanel() {
  const { data, error, refresh } = usePolling(getRouting, 1500);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  async function changeMode(name, mode) {
    setBusy(true);
    setActionError(null);
    try {
      await setGatewayMode(name, mode);
      await refresh();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (error && !data) {
    return (
      <section className="card">
        <h2>Gateways and router</h2>
        <p className="error">{error}. Is the backend running on port 4000?</p>
      </section>
    );
  }
  if (!data) {
    return (
      <section className="card">
        <h2>Gateways and router</h2>
        <p className="hint">Loading...</p>
      </section>
    );
  }

  const names = Object.keys(data.gateways);
  const decisions = [...data.decisions].reverse().slice(0, 5);

  return (
    <section className="card">
      <h2>Gateways and router</h2>
      <p className="hint">
        Failure Lab: change a gateway mode, send payments, and watch the router and the circuit breaker react.
      </p>
      {actionError && <p className="error">{actionError}</p>}

      <table>
        <thead>
          <tr>
            <th>Gateway</th>
            <th>Mode</th>
            <th>Circuit</th>
            <th>Samples</th>
            <th>Success</th>
            <th>Avg ms</th>
            <th>Score</th>
          </tr>
        </thead>
        <tbody>
          {names.map((name) => {
            const g = data.gateways[name];
            return (
              <tr key={name}>
                <td>
                  <strong>{name}</strong>
                </td>
                <td>
                  <span className={`badge mode-${data.modes[name]}`}>{data.modes[name]}</span>
                </td>
                <td>
                  <span className={`badge circuit-${g.circuit}`}>{g.circuit}</span>
                </td>
                <td>{g.samples}</td>
                <td>{g.successRate === null ? '-' : `${Math.round(g.successRate * 100)}%`}</td>
                <td>{g.avgLatencyMs === null ? '-' : g.avgLatencyMs}</td>
                <td>{g.score}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="mode-buttons">
        {names.map((name) => (
          <div key={name} className="mode-row">
            <span>Gateway {name}:</span>
            {MODES.map((mode) => (
              <button
                key={mode}
                disabled={busy || data.modes[name] === mode}
                onClick={() => changeMode(name, mode)}
              >
                {mode}
              </button>
            ))}
          </div>
        ))}
      </div>

      <h3>Latest routing decisions</h3>
      {decisions.length === 0 ? (
        <p className="hint">No decisions yet. Send a payment.</p>
      ) : (
        <ul className="decisions">
          {decisions.map((d, i) => (
            <li key={`${d.at}-${i}`}>
              <span className="badge">{d.mode}</span> {d.explanation}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}