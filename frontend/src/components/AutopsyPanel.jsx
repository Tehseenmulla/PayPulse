import { getAutopsy } from '../api.js';
import { usePolling } from '../usePolling.js';

export default function AutopsyPanel({ paymentId }) {
  const { data, error } = usePolling(
    paymentId ? () => getAutopsy(paymentId) : null,
    1500,
    [paymentId]
  );

  if (!paymentId) {
    return (
      <section className="card">
        <h2>Payment autopsy</h2>
        <p className="hint">Select a payment from the list.</p>
      </section>
    );
  }
  if (error && !data) {
    return (
      <section className="card">
        <h2>Payment autopsy</h2>
        <p className="error">{error}</p>
      </section>
    );
  }
  if (!data) {
    return (
      <section className="card">
        <h2>Payment autopsy</h2>
        <p className="hint">Loading...</p>
      </section>
    );
  }

  return (
    <section className="card">
      <h2>Payment autopsy</h2>
      <p className="summary">{data.summary}</p>
      <div className="badges">
        <span className={`badge status-${data.status}`}>{data.status}</span>
        <span className="badge">{data.cause.category}</span>
        <span className={`badge money-${data.money.status}`}>Money: {data.money.status}</span>
      </div>
      <p>{data.money.explanation}</p>
      <p>
        <strong>Next step:</strong> {data.recommendedAction}
      </p>

      <h3>Attempts</h3>
      <p>
        {data.attempts.count} attempts, {data.attempts.retries} retries, gateways:{' '}
        {data.attempts.gateways.join(', ') || 'none yet'}
      </p>

      {data.findings.length > 0 && (
        <>
          <h3>Findings</h3>
          <ul>
            {data.findings.map((f) => (
              <li key={f.code}>
                <strong>{f.code}</strong>: {f.text}
              </li>
            ))}
          </ul>
        </>
      )}

      {data.routing.length > 0 && (
        <>
          <h3>Routing</h3>
          <ul>
            {data.routing.map((r) => (
              <li key={r.attempt}>
                Attempt {r.attempt} on {r.gateway} ({r.mode}): {r.explanation}
              </li>
            ))}
          </ul>
        </>
      )}

      <h3>Timeline</h3>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Time</th>
            <th>Event</th>
            <th>Gateway</th>
            <th>Code</th>
          </tr>
        </thead>
        <tbody>
          {data.timeline.map((t) => (
            <tr key={t.sequence}>
              <td>{t.sequence}</td>
              <td>{t.at ? new Date(t.at).toLocaleTimeString() : '-'}</td>
              <td>{t.type.replace('Payment', '')}</td>
              <td>{t.gateway || '-'}</td>
              <td>{t.code || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}