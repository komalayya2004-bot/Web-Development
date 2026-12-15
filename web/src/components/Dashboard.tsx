import { useState } from 'react';
import type { User } from '../types/api';
import { mockProducts, mockStock } from '../mocks/mockData';
import ItemMaster from '../pages/ItemMaster';
import StockByLocation from '../pages/StockByLocation';
import './Dashboard.css';

interface DashboardProps {
  user: User;
  token: string;
  onLogout: () => void;
}

type Page = 'Dashboard' | 'Item Master' | 'Stock by Location';

function Dashboard({ user, token, onLogout }: DashboardProps) {
  const [activePage, setActivePage] = useState<Page>('Dashboard');

  const locations = Array.from(
    new Map(
      mockStock
        .flatMap((stock) => stock.sites)
        .map((site) => [site.siteId, site.siteName])
    ).entries()
  );

  const pages: Page[] = [
    'Dashboard',
    'Item Master',
    'Stock by Location',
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
              aria-current={activePage === page ? 'page' : undefined}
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

          <strong>Demo Mode</strong>
        </header>

        <p role="note">
          Demo Mode — All inventory data is illustrative.
          No changes are saved to the database.
        </p>

        {activePage === 'Item Master' && (
          <ItemMaster token={token} />
        )}

        {activePage === 'Stock by Location' && (
          <StockByLocation token={token} />
        )}

        {activePage === 'Dashboard' && (
          <>
            <h1>Dashboard</h1>
            <p>Welcome to StockRoom, {user.name}.</p>

            <div className="stats-grid">

              <div className="stat-card">
                <h3>Total Items</h3>
                <h2>{mockProducts.length}</h2>
              </div>

              <div className="stat-card">
                <h3>Total Locations</h3>
                <h2>{locations.length}</h2>
              </div>

            </div>

            <div className="locations-card">
              <h2>Stock Locations</h2>

              <ul>
                {locations.map(([id, name]) => (
                  <li key={id}>{name}</li>
                ))}
              </ul>
            </div>
          </>
        )}

      </main>
    </div>
  );
}

export default Dashboard;