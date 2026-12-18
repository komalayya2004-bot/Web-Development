import { useState } from 'react';
import type { LoginResponse } from './types/api';
import ApiHealth from './components/ApiHealth';
import Dashboard from './components/Dashboard';
import Login from './pages/Login';

function App() {
  const [showLogin, setShowLogin] = useState(false);
  const [session, setSession] =
    useState<LoginResponse | null>(null);

  const [sessionMessage, setSessionMessage] = useState('');

  function handleLogin(newSession: LoginResponse) {
    setSessionMessage('');
    setSession(newSession);
  }

  function handleLogout() {
    setSession(null);
    setSessionMessage('');
    setShowLogin(true);
  }

  function handleSessionExpired() {
    setSession(null);
    setSessionMessage(
      'Your session is no longer valid. Please sign in again.'
    );
    setShowLogin(true);
  }

  if (session) {
    return (
      <Dashboard
        user={session.user}
        token={session.token}
        onLogout={handleLogout}
        onSessionExpired={handleSessionExpired}
      />
    );
  }

  if (showLogin) {
    return (
      <>
        <div
          style={{
            padding: '16px 24px',
            backgroundColor: '#f1f5f9',
          }}
        >
          <button
            onClick={() => {
              setShowLogin(false);
              setSessionMessage('');
            }}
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
            Back to API Health
          </button>

          {sessionMessage && (
            <p role="alert" style={{ color: '#b45309' }}>
              {sessionMessage}
            </p>
          )}
        </div>

        <Login onLogin={handleLogin} />
      </>
    );
  }

  return (
    <>
      <ApiHealth />

      <div
        style={{
          textAlign: 'center',
          padding: '24px',
        }}
      >
        <button
          onClick={() => setShowLogin(true)}
          style={{
            backgroundColor: '#172554',
            color: 'white',
            padding: '12px 24px',
            border: 'none',
            borderRadius: '8px',
            cursor: 'pointer',
            fontWeight: 600,
          }}
        >
          Open StockRoom
        </button>

        <p>Staging Environment - Test data only.</p>
      </div>
    </>
  );
}

export default App;