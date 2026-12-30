import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sidebar } from './components/Sidebar';
import { Icon } from './components/Icon';
import { useAuth } from './hooks/useAuth';
import { hasMinistryAccess } from './services/authApi';
import { NotificationGate } from './components/NotificationGate';

/**
 * JP 29/12 (contrat 29_12_2026/02 §11.1 n°2) : pages ouvertes à un administrateur de ville ou d'équipe
 * SANS rôle de dirigeant. Toute autre page de l'espace ministère le renvoie à Organisation.
 */
const DELEGATE_PATHS = ['/organisation', '/settings', '/contact'];

export function AppShell() {
  const navigate = useNavigate();
  const location = useLocation();
  const { ready, isAuthenticated, canAccessWeb, me } = useAuth();
  const { t } = useTranslation();
  // Mobile : la sidebar devient un tiroir (fermé par défaut, ouvert via le hamburger).
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => {
    if (!ready) return;
    if (!isAuthenticated || !canAccessWeb) {
      navigate('/login', { replace: true });
    }
  }, [ready, isAuthenticated, canAccessWeb, navigate]);

  // Fermer le tiroir à chaque navigation (mobile).
  useEffect(() => {
    setNavOpen(false);
  }, [location.pathname]);

  if (!ready) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'grid',
          placeItems: 'center',
          color: 'var(--ink-500)',
          fontFamily: 'var(--font-sans)',
        }}
      >
        {t('common.loading')}
      </div>
    );
  }

  if (!isAuthenticated || !canAccessWeb) return null;
  if (!hasMinistryAccess(me) && !DELEGATE_PATHS.some((p) => location.pathname.startsWith(p))) {
    return <Navigate to="/organisation" replace />;
  }

  return (
    <div className={`app-shell ${navOpen ? 'nav-open' : ''}`}>
      <Sidebar />
      {navOpen && <div className="nav-backdrop" onClick={() => setNavOpen(false)} />}
      <main className="main">
        <div className="mobile-topbar">
          <button
            type="button"
            className="nav-burger"
            aria-label={t('nav.menu', 'Menu')}
            onClick={() => setNavOpen((v) => !v)}
          >
            <Icon name="menu" size={20} />
          </button>
          <span className="mobile-topbar-title">Shephr</span>
        </div>
        <Outlet />
        {/* D-WEB-06 (JP 27/10) — Parité mobile → web : rappels et campagnes à l'ouverture. */}
        <NotificationGate />
      </main>
    </div>
  );
}
