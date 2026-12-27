import { useState } from 'react';
import GatewayPanel from './components/GatewayPanel.jsx';
import PaymentsPanel from './components/PaymentsPanel.jsx';
import AutopsyPanel from './components/AutopsyPanel.jsx';

export default function App() {
  const [selectedId, setSelectedId] = useState(null);

  return (
    <div className="app">
      <header>
        <h1>PayPulse</h1>
        <p>Payment reliability simulation. No real money, no real cards.</p>
      </header>
      <main className="grid">
        <GatewayPanel />
        <PaymentsPanel selectedId={selectedId} onSelect={setSelectedId} />
        <AutopsyPanel paymentId={selectedId} />
      </main>
    </div>
  );
}