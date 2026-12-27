import { useState } from 'react';
import type { User } from '../types/api';
import ItemMaster from '../pages/ItemMaster';
import StockByLocation from '../pages/StockByLocation';
import Transfers from '../pages/Transfers';
import './Dashboard.css';

interface DashboardProps {
  user: User;
  token: string;
  onLogout: () => void;
  onSessionExpired: () => void;
}

type Page =
  | 'Dashboard'
  | 'Item Master'
  | 'Stock by Location'
  | 'Transfers';

function Dashboard({
  user,
  token,
  onLogout,
  onSessionExpired,
}: DashboardProps) {
  const [activePage, setActivePage] =
    useState<Page>('Dashboard');

const pages: Page[] = [
  'Dashboard',
  'Item Master',
  'Stock by Location',
  'Transfers',
];

  return (
    <div className="dashboard-layout">

      <aside className="sidebar">
        <h2>StockRoom</h2>

        <nav aria-label="Main navigation">
          {pages.map((page) => (
            <button
              key={page}
              className={activePage === page ? 'active' : ''}
              onClick={() => setActivePage(page)}
              aria-current={
                activePage === page ? 'page' : undefined
              }
            >
              {page}
            </button>
          ))}

          <button
            className="logout-btn"
            onClick={onLogout}
          >
            Logout
          </button>
        </nav>
      </aside>

      <main className="dashboard-main">

        <header className="topbar">
          <div>
            <h3>{user.name}</h3>
            <span>{user.role.replace(/_/g, ' ')}</span>
          </div>

          <strong>Staging</strong>
        </header>

        <p role="note">
          Staging Environment - Test data only.
        </p>

        {activePage === 'Item Master' && (
          <ItemMaster
            token={token}
            onSessionExpired={onSessionExpired}
          />
        )}

        {activePage === 'Stock by Location' && (
          <StockByLocation
            token={token}
            onSessionExpired={onSessionExpired}
          />
        )}

        {activePage === 'Transfers' && (
          <Transfers
            user={user}
            token={token}
            onSessionExpired={onSessionExpired}
          />
        )}

        {activePage === 'Dashboard' && (
          <>
            <h1>Dashboard</h1>
            <p>Welcome to StockRoom, {user.name}.</p>

            <div className="stats-grid">

              <div className="stat-card">
                <h3>Assigned Locations</h3>
                <h2>{user.siteIds.length}</h2>
              </div>

              <div className="stat-card">
                <h3>Account Role</h3>
                <h2>{user.role.replace(/_/g, ' ')}</h2>
              </div>

            </div>

            <div className="locations-card">
              <h2>Inventory Overview</h2>

              <p>
                Search inventory products and view
                database-backed stock availability.
              </p>

              <button
                onClick={() => setActivePage('Item Master')}
              >
                Browse Items
              </button>

              {' '}

              <button
                onClick={() =>
                  setActivePage('Stock by Location')
                }
              >
                View Stock
              </button>
            </div>
          </>
        )}

      </main>
    </div>
  );
}

export default Dashboard;