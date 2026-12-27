// Abhi ek fixed merchant. Login baad mein aayega.
const MERCHANT = 'demo_merchant';

async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Merchant-Id': MERCHANT,
      ...(options.headers || {}),
    },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error((body && body.error) || `Request failed (${res.status})`);
  return body;
}

export const getRouting = () => request('/admin/routing');

export const setGatewayMode = (name, mode) =>
  request(`/admin/routing/gateways/${name}/mode`, {
    method: 'POST',
    body: JSON.stringify({ mode }),
  });

export const listPayments = () => request('/payments');

// Har click par nayi Idempotency-Key, to har click ek nayi payment banata hai
export const createPayment = (amountInPaise) =>
  request('/payments', {
    method: 'POST',
    headers: { 'Idempotency-Key': `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` },
    body: JSON.stringify({ amount: amountInPaise }),
  });

export const getAutopsy = (id) => request(`/payments/${id}/autopsy`);