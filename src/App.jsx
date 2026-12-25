import { useEffect, useState } from 'react';
import Home from './views/Home.jsx';
import Builder from './views/Builder.jsx';
import Viewer from './views/Viewer.jsx';
import { BrandGlyph, ArrowUpRightIcon, XIcon, CheckIcon, WarningIcon, InfoIcon } from './components/Icons.jsx';
import AccountMenu from './components/AccountMenu.jsx';
import { loadConnection } from './lib/storage.js';

function parseRoute() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const qi = raw.indexOf('?');
  const path = qi >= 0 ? raw.slice(0, qi) : raw;
  const query = qi >= 0 ? raw.slice(qi + 1) : '';
  if (path === 'c') return { view: 'viewer', query };
  if (path === 'new') return { view: 'builder', query: '' };
  return { view: 'home', query: '' };
}

export default function App() {
  const [route, setRoute] = useState(parseRoute);
  const [conn, setConn] = useState(() => loadConnection());
  const [toasts, setToasts] = useState([]);

  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute());
      window.scrollTo({ top: 0, behavior: 'instant' });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const notify = (message, kind = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  };

  const dismissToast = (id) => setToasts((prev) => prev.filter((t) => t.id !== id));

  const isViewer = route.view === 'viewer';

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#/" aria-label="Shelby Capsule home">
            <span className="brand-mark">
              <BrandGlyph size={21} />
            </span>
            <span className="brand-text">
              <strong>Shelby Capsule</strong>
              <span className="brand-sub">sealed data shipping</span>
            </span>
          </a>

          <nav className="topnav" aria-label="Primary">
            {!isViewer && (
              <>
                <a className={`nav-link ${route.view === 'home' ? 'is-active' : ''}`} href="#/">
                  Vault
                </a>
                <a className={`nav-link ${route.view === 'builder' ? 'is-active' : ''}`} href="#/new">
                  New capsule
                </a>
              </>
            )}
            {isViewer && (
              <a className="nav-link" href="#/new">
                Create your own
              </a>
            )}
            <a
              className="nav-link nav-ext"
              href="https://docs.shelby.xyz/tools/s3-gateway"
              target="_blank"
              rel="noreferrer"
            >
              Docs
              <ArrowUpRightIcon size={13} />
            </a>
            <AccountMenu notify={notify} />
          </nav>
        </div>
      </header>

      <main className="main">
        {route.view === 'home' && (
          <Home conn={conn} onConnChange={setConn} notify={notify} />
        )}
        {route.view === 'builder' && <Builder conn={conn} notify={notify} />}
        {route.view === 'viewer' && <Viewer query={route.query} />}
      </main>

      <footer className="foot">
        <span>Keys stay in your browser · no backend · built for the Shelby S3 Gateway</span>
        <span className="foot-right">AES-256-GCM · SHA-256 manifest · 10 MiB aware</span>
        <span className="foot-links">
          <a href="/privacy.html">Privacy Policy</a>
          <a href="/terms.html">Terms of Service</a>
        </span>
      </footer>

      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => {
          const Icon = t.kind === 'success' ? CheckIcon : t.kind === 'warn' ? WarningIcon : InfoIcon;
          return (
            <div key={t.id} className={`toast toast-${t.kind}`}>
              <Icon size={16} className="toast-icon" />
              <span className="toast-msg">{t.message}</span>
              <button className="toast-x" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
                <XIcon size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
