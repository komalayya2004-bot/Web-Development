import { useState } from 'react';
import type { LoginResponse } from './types/api';
import ApiHealth from './components/ApiHealth';
import Dashboard from './components/Dashboard';
import Login from './pages/Login';

function App() {
  const [demoMode, setDemoMode] = useState(false);

  const [session, setSession] =
    useState<LoginResponse | null>(null);

  function handleLogout() {
    setSession(null);
    setDemoMode(false);
  }

  if (session) {
    return (
      <Dashboard
        user={session.user}
        token={session.token}
        onLogout={handleLogout}
      />
    );
  }

  if (demoMode) {
    return (
      <>
        <div style={{ padding: '16px 24px', backgroundColor: '#f1f5f9' }}>
  <button
    onClick={() => setDemoMode(false)}
    style={{
      backgroundColor: '#172554',
      color: 'white',
      padding: '10px 18px',
      border: 'none',
      borderRadius: '8px',
      cursor: 'pointer',
      fontSize: '14px',
      fontWeight: 600,
    }}
  >
    ← Back to API Health
  </button>
</div>

        <Login onLogin={setSession} />
      </>
    );
  }

  return (
    <>
      <ApiHealth />

      <div style={{
        textAlign: 'center',
        padding: '20px',
      }}>
        <button
          onClick={() => setDemoMode(true)}
          style={{
            backgroundColor: '#2563eb',
            color: 'white',
            padding: '12px 24px',
            border: 'none',
            borderRadius: '8px',
            cursor: 'pointer',
            fontSize: '16px',
          }}
        >
          Open StockRoom Demo
        </button>

        <p>
          Explore the inventory interface using fictional data.
        </p>
      </div>
    </>
  );
}

export default App;
