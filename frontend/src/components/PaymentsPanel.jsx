import { useState } from 'react';
import { createPayment, listPayments } from '../api.js';
import { usePolling } from '../usePolling.js';

const rupees = (paise, currency) =>
  (paise / 100).toLocaleString('en-IN', { style: 'currency', currency });

export default function PaymentsPanel({ selectedId, onSelect }) {
  const { data, error, refresh } = usePolling(listPayments, 1500);
  const [amount, setAmount] = useState('500');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  async function send(count) {
    const paise = Math.round(Number(amount) * 100);
    if (!Number.isInteger(paise) || paise <= 0) {
      setMessage('Enter an amount above 0');
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      for (let i = 0; i < count; i += 1) {
        const payment = await createPayment(paise);
        onSelect(payment.id); // aakhri payment chuni hui rahegi
      }
      await refresh();
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <h2>Payments</h2>
      <div className="send-row">
        <label>
          Amount (INR){' '}
          <input
            type="number"
            min="1"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <button disabled={busy} onClick={() => send(1)}>
          Send payment
        </button>
        <button disabled={busy} onClick={() => send(10)}>
          Send 10
        </button>
      </div>
      {message && <p className="error">{message}</p>}
      {error && !data && <p className="error">{error}</p>}

      {data && data.length === 0 && <p className="hint">No payments yet.</p>}
      {data && data.length > 0 && (
        <table className="clickable">
          <thead>
            <tr>
              <th>ID</th>
              <th>Amount</th>
              <th>Status</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {data.map((p) => (
              <tr
                key={p.id}
                className={p.id === selectedId ? 'selected' : ''}
                onClick={() => onSelect(p.id)}
              >
                <td>...{p.id.slice(-6)}</td>
                <td>{rupees(p.amount, p.currency)}</td>
                <td>
                  <span className={`badge status-${p.status}`}>{p.status}</span>
                </td>
                <td>{new Date(p.createdAt).toLocaleTimeString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}