import { useState } from 'react';
import type { FormEvent } from 'react';
import type { LoginResponse } from '../types/api';
import { login } from '../services/mockApi';
import './Login.css';

interface LoginProps {
  onLogin: (session: LoginResponse) => void;
}

function Login({ onLogin }: LoginProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const session = await login({ email, password });
      onLogin(session);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Login failed'
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">

        <h1>StockRoom</h1>
        <p>Inventory Management System</p>

        <div className="demo-notice">
          Demo Mode — Fictional data only.
          This is not real authentication.
        </div>

        <form onSubmit={handleSubmit}>

          <label htmlFor="login-email">
            Email Address
          </label>

          <input
            id="login-email"
            type="email"
            placeholder="Enter your email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />

          <label htmlFor="login-password">
            Password
          </label>

          <input
            id="login-password"
            type="password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />

          {error && (
            <p className="login-error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" disabled={loading}>
            {loading ? 'Logging in...' : 'Demo Login'}
          </button>

        </form>

        <div className="demo-credentials">
          <strong>Demo Credentials</strong>
          <p>Email: demo@example.com</p>
          <p>Password: demo123</p>
        </div>

      </div>
    </div>
  );
}

export default Login;