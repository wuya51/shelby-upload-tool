import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_CONNECTION,
  normalizeConnection,
  validateConnection,
  testConnection,
  listAllObjects,
  presignGetUrl,
  deleteObject,
  friendlyS3Error,
} from '../lib/s3.js';
import { buildShareLink } from '../lib/share.js';
import { billedBytes, isCapsuleKey, FREE_TIER_BYTES, MODE_KEY, MODE_PASSPHRASE } from '../lib/capsule.js';
import { formatBilled, formatBytes, formatDate, formatPercent } from '../lib/format.js';
import { connectionFingerprint } from '../lib/syncMerge.js';
import {
  saveConnection,
  clearConnection,
  getVault,
  deleteVaultItem,
  getRememberedConnections,
  forgetRememberedConnection,
  isSyncEnabled,
  getGoogleSession,
  subscribeStorage,
} from '../lib/storage.js';
import SharePanel from '../components/SharePanel.jsx';
import KeyGuide from '../components/KeyGuide.jsx';
import {
  ArrowRightIcon,
  CapsuleIcon,
  CloudIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  InfoIcon,
  KeyIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  ShareIcon,
  ShieldIcon,
  TrashIcon,
  UnlockIcon,
  VaultIcon,
  WarningIcon,
  XIcon,
} from '../components/Icons.jsx';

export default function Home({ conn, onConnChange, notify }) {
  return conn ? <VaultView conn={conn} onConnChange={onConnChange} notify={notify} /> : <ConnectView onConnected={onConnChange} notify={notify} />;
}

/* ------------------------------ Connect view ----------------------------- */

function ConnectView({ onConnected, notify }) {
  const [form, setForm] = useState(() => ({ ...DEFAULT_CONNECTION, remember: false }));
  const [showSecret, setShowSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const [remembered, setRemembered] = useState(() => getRememberedConnections());
  const [googleEmail, setGoogleEmail] = useState(() => getGoogleSession()?.profile?.email || '');
  const [syncOn, setSyncOn] = useState(() => isSyncEnabled());

  useEffect(() => {
    const refresh = () => {
      setRemembered(getRememberedConnections());
      setGoogleEmail(getGoogleSession()?.profile?.email || '');
      setSyncOn(isSyncEnabled());
    };
    // Saved connections can arrive from Drive (e.g. on a new device) while this screen is open.
    return subscribeStorage((kind) => {
      if (kind !== 'vault') refresh();
    });
  }, []);

  const update = (key, value) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (error) setError('');
  };

  const submit = async (e) => {
    e.preventDefault();
    const next = normalizeConnection(form);
    const invalid = validateConnection(next);
    if (invalid) {
      setError(invalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await testConnection(next);
      saveConnection(next, form.remember);
      onConnected(next);
      notify(`Connected to ${next.bucket}.`, 'success');
    } catch (err) {
      setError(friendlyS3Error(err));
    } finally {
      setBusy(false);
    }
  };

  const connectSaved = async (item) => {
    const next = normalizeConnection(item);
    const invalid = validateConnection(next);
    if (invalid) {
      notify(invalid, 'error');
      return;
    }
    const fp = connectionFingerprint(next);
    setBusyId(fp);
    setError('');
    try {
      await testConnection(next);
      saveConnection(next, true);
      onConnected(next);
      notify(`Connected to ${next.bucket}.`, 'success');
    } catch (err) {
      setError(friendlyS3Error(err));
    } finally {
      setBusyId('');
    }
  };

  const forgetSaved = (item) => {
    const fp = connectionFingerprint(item);
    if (!forgetRememberedConnection(fp)) return;
    setRemembered(getRememberedConnections());
    notify(
      syncOn && googleEmail
        ? 'Saved connection removed — your Drive backup updates in a moment.'
        : 'Saved connection removed from this device.',
      'info',
    );
  };

  const fillFromPaste = (parsed) => {
    setForm((f) => ({
      ...f,
      accessKeyId: parsed.accessKeyId || f.accessKeyId,
      secretAccessKey: parsed.secretAccessKey || f.secretAccessKey,
      bucket: parsed.bucket || f.bucket,
    }));
    if (error) setError('');
    if (parsed.accessKeyId && parsed.secretAccessKey) {
      const parts = [
        'Access Key ID',
        'Secret Access Key',
        parsed.bucket ? 'Bucket' : '',
      ].filter(Boolean);
      notify(`Filled ${parts.join(', ')} from your paste — review and connect.`, 'success');
    }
  };

  const openAccount = () => window.dispatchEvent(new CustomEvent('shelby:open-account'));
  const hasSaved = remembered.length > 0;
  const syncReady = syncOn && !!googleEmail;

  return (
    <div className="home">
      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">
            <span className="dot" />
            Shelby Capsule · Shelby S3 Gateway
          </span>
          <h1>
            Ship tiny files as one <span className="grad-mint">sealed capsule.</span>
          </h1>
          <p className="lede">
            Shelby meters every object at a 10 MiB minimum — so a folder of small files quietly drains your free tier.
            Capsule packs them into a single object, seals it with AES-256-GCM, and hands you a zero-knowledge link
            that opens in any browser. No account is needed — Google sign-in is optional and only for Drive backup.
          </p>

          <div className="hero-stats">
            <div className="stat-mini">
              <b>10 MiB</b>
              <span>billing floor per object</span>
            </div>
            <div className="stat-mini">
              <b>10 GiB</b>
              <span>free storage every month</span>
            </div>
            <div className="stat-mini">
              <b>0</b>
              <span>servers between you and Shelby</span>
            </div>
          </div>

          <ol className="steps" aria-label="How it works">
            <li>
              <span>01</span>Drop files
            </li>
            <li>
              <span>02</span>Seal in browser
            </li>
            <li>
              <span>03</span>Ship to Shelby
            </li>
            <li>
              <span>04</span>Share a link
            </li>
          </ol>
        </div>

        <div className="panel panel-pad connect-card">
          {hasSaved && (
            <div className="saved-block">
              <div className="saved-head">
                <span className="mini-label">Saved connections</span>
                {syncReady && (
                  <span className="badge badge-mint">
                    <CloudIcon size={11} />
                    synced via Drive
                  </span>
                )}
              </div>
              <ul className="saved-list">
                {remembered.map((item) => {
                  const fp = connectionFingerprint(item);
                  const working = busyId === fp;
                  return (
                    <li key={fp} className="saved-card" title={`${item.endpoint} · region ${item.region || 'default'}`}>
                      <span className="saved-icon">
                        <KeyIcon size={15} />
                      </span>
                      <div className="saved-text">
                        <strong title={item.bucket}>{item.bucket}</strong>
                        <span>
                          <code>{maskKey(item.accessKeyId)}</code>
                          {item.savedAt ? ` · ${formatDate(item.savedAt)}` : ''}
                        </span>
                      </div>
                      <div className="saved-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => connectSaved(item)}
                          disabled={working || busy}
                        >
                          {working ? 'Connecting…' : 'Connect'}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          title="Forget this saved connection"
                          aria-label="Forget saved connection"
                          onClick={() => forgetSaved(item)}
                          disabled={working}
                        >
                          <TrashIcon size={15} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="connect-head">
            <span className="tile-icon is-mint">
              <KeyIcon size={18} />
            </span>
            <div>
              <h2>{hasSaved ? 'Connect another bucket' : 'Connect your bucket'}</h2>
              <p>Create an access key in the Shelby console. It stays in this browser and signs every request locally.</p>
            </div>
          </div>

          <form className="form-stack" onSubmit={submit}>
            <div className="field">
              <label htmlFor="c-bucket">Bucket</label>
              <input
                id="c-bucket"
                className="input mono"
                placeholder="my-first-shelby-bucket"
                value={form.bucket}
                onChange={(e) => update('bucket', e.target.value)}
                autoComplete="off"
                spellCheck="false"
              />
            </div>

            <div className="field">
              <label htmlFor="c-ak">Access Key ID</label>
              <input
                id="c-ak"
                className="input mono"
                placeholder="SHLB…"
                value={form.accessKeyId}
                onChange={(e) => update('accessKeyId', e.target.value)}
                autoComplete="off"
                spellCheck="false"
              />
            </div>

            <div className="field">
              <label htmlFor="c-sk">Secret Access Key</label>
              <div className="input-wrap">
                <input
                  id="c-sk"
                  className="input mono input-has-btn"
                  type={showSecret ? 'text' : 'password'}
                  placeholder="shelby_…"
                  value={form.secretAccessKey}
                  onChange={(e) => update('secretAccessKey', e.target.value)}
                  autoComplete="off"
                  spellCheck="false"
                />
                <button
                  type="button"
                  className="input-btn"
                  onClick={() => setShowSecret((s) => !s)}
                  aria-label={showSecret ? 'Hide secret' : 'Show secret'}
                >
                  {showSecret ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                </button>
              </div>
            </div>

            <div className="form-row">
              <div className="field">
                <label htmlFor="c-endpoint">Endpoint</label>
                <input
                  id="c-endpoint"
                  className="input mono small"
                  value={form.endpoint}
                  onChange={(e) => update('endpoint', e.target.value)}
                  autoComplete="off"
                  spellCheck="false"
                />
              </div>
              <div className="field">
                <label htmlFor="c-region">Region</label>
                <input
                  id="c-region"
                  className="input mono small"
                  value={form.region}
                  onChange={(e) => update('region', e.target.value)}
                  autoComplete="off"
                  spellCheck="false"
                />
              </div>
            </div>

            <label className="check-row">
              <input
                type="checkbox"
                checked={form.remember}
                onChange={(e) => update('remember', e.target.checked)}
              />
              <span>
                Remember on this device <em>(stores the secret in this browser; otherwise cleared when the tab closes)</em>
              </span>
            </label>

            <p className={`field-hint ${syncReady ? 'is-sync' : ''}`}>
              <CloudIcon size={13} />
              <span>
                {syncReady ? (
                  'Drive backup is on — a remembered connection is pushed to your Google Drive right after it connects.'
                ) : (
                  <>
                    Local only by default.{' '}
                    <button type="button" className="link-btn" onClick={openAccount}>
                      {googleEmail ? 'Turn on Drive backup' : 'Sign in & back up to Drive'}
                    </button>
                  </>
                )}
              </span>
            </p>

            {error && (
              <div className="alert alert-error" role="alert">
                <WarningIcon size={16} />
                <span>{error}</span>
              </div>
            )}

            <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy}>
              {busy ? (
                <>
                  <span className="spinner" />
                  Checking key…
                </>
              ) : (
                <>
                  Connect to bucket
                  <ArrowRightIcon size={17} />
                </>
              )}
            </button>
          </form>

          <KeyGuide signedInEmail={googleEmail} syncOn={syncOn} onFill={fillFromPaste} />
        </div>
      </section>
    </div>
  );
}

/* ------------------------------- Vault view ------------------------------ */

function maskKey(key) {
  if (!key) return '—';
  if (key.length <= 12) return `${key.slice(0, 4)}…`;
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}

function VaultView({ conn, onConnChange, notify }) {
  const [state, setState] = useState({ loading: true, objects: [], error: '' });
  const [query, setQuery] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [shareTarget, setShareTarget] = useState(null);
  const [vault, setVault] = useState(() => getVault());

  const fetchObjects = async () => {
    const objects = await listAllObjects(conn);
    objects.sort((a, b) => String(b.lastModified || '').localeCompare(String(a.lastModified || '')));
    return objects;
  };

  const load = async () => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const objects = await fetchObjects();
      setState({ loading: false, objects, error: '' });
      setVault(getVault());
    } catch (err) {
      setState({ loading: false, objects: [], error: friendlyS3Error(err) });
    }
  };

  useEffect(() => {
    let alive = true;
    fetchObjects()
      .then((objects) => {
        if (alive) setState({ loading: false, objects, error: '' });
      })
      .catch((err) => {
        if (alive) setState({ loading: false, objects: [], error: friendlyS3Error(err) });
      });
    return () => {
      alive = false;
    };
  }, [conn]);

  const totals = useMemo(() => {
    let billed = 0;
    let raw = 0;
    let capsules = 0;
    for (const o of state.objects) {
      billed += billedBytes(o.size);
      raw += o.size;
      if (isCapsuleKey(o.key)) capsules++;
    }
    return { billed, raw, capsules, overhead: billed - raw, share: billed / FREE_TIER_BYTES };
  }, [state.objects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return state.objects;
    return state.objects.filter((o) => o.key.toLowerCase().includes(q));
  }, [state.objects, query]);

  const disconnect = () => {
    clearConnection();
    onConnChange(null);
    notify('Disconnected — credentials removed from this browser.', 'info');
  };

  const openObject = async (obj) => {
    try {
      setBusyKey(obj.key);
      const url = await presignGetUrl(conn, obj.key, 3600);
      if (!isCapsuleKey(obj.key)) {
        window.open(url, '_blank', 'noopener,noreferrer');
        return;
      }
      const entry = vault[obj.key];
      const link = buildShareLink({
        presignedUrl: url,
        keyB64: entry && entry.mode === MODE_KEY ? entry.keyB64 : null,
      });
      window.location.hash = link.slice(link.indexOf('#'));
    } catch (err) {
      notify(friendlyS3Error(err), 'error');
    } finally {
      setBusyKey('');
    }
  };

  const doDelete = async (key) => {
    try {
      setBusyKey(key);
      await deleteObject(conn, key);
      deleteVaultItem(key);
      setState((s) => ({ ...s, objects: s.objects.filter((o) => o.key !== key) }));
      setConfirmKey('');
      setVault(getVault());
      if (shareTarget && shareTarget.key === key) setShareTarget(null);
      notify('Object deleted.', 'success');
    } catch (err) {
      notify(friendlyS3Error(err), 'error');
    } finally {
      setBusyKey('');
    }
  };

  const shareEntry = shareTarget ? vault[shareTarget.key] : null;

  return (
    <div className="vault">
      <div className="page-head">
        <div>
          <span className="eyebrow eyebrow-plain">
            <VaultIcon size={13} />
            Your vault
          </span>
          <h1>{conn.bucket}</h1>
          <div className="sub">
            <span className="mono-chip">{conn.endpoint.replace(/^https?:\/\//, '')}</span>
            <span>·</span>
            <span>region {conn.region}</span>
            <span>·</span>
            <span className="mono-chip" title={conn.accessKeyId}>
              {maskKey(conn.accessKeyId)}
            </span>
          </div>
        </div>
        <div className="head-actions">
          <button className="btn" type="button" onClick={load} disabled={state.loading}>
            <RefreshIcon size={16} className={state.loading ? 'spin' : ''} />
            Refresh
          </button>
          <button className="btn btn-ghost" type="button" onClick={disconnect}>
            Disconnect
          </button>
          <a className="btn btn-primary" href="#/new">
            <PlusIcon size={17} />
            New capsule
          </a>
        </div>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-label">
            <ShieldIcon size={13} />
            Billed storage · free tier
          </span>
          <div className="stat-value">
            {state.loading ? '—' : formatBilled(totals.billed)} <small>/ 10 GiB</small>
          </div>
          <div className="meter">
            <div
              className={`meter-fill ${totals.share >= 0.9 ? 'is-hot' : ''}`}
              style={{ width: `${Math.min(100, (state.loading ? 0 : totals.share) * 100)}%` }}
            />
          </div>
          <p className="stat-note">
            {formatPercent(totals.share)} of the monthly free tier (estimate, 10 MiB minimum per object).
          </p>
        </div>

        <div className="stat-card">
          <span className="stat-label">
            <CapsuleIcon size={14} />
            Objects
          </span>
          <div className="stat-value">{state.loading ? '—' : state.objects.length}</div>
          <p className="stat-note">
            {formatBytes(totals.raw)} of real data · {totals.capsules} capsule{totals.capsules === 1 ? '' : 's'}
          </p>
        </div>

        <div className="stat-card">
          <span className="stat-label">
            <InfoIcon size={14} />
            Rounding overhead
          </span>
          <div className="stat-value">{state.loading ? '—' : formatBilled(totals.overhead)}</div>
          <p className="stat-note">What the 10 MiB object minimum adds on top of the real bytes.</p>
        </div>
      </div>

      <div className="panel list-panel">
        <div className="list-toolbar">
          <h2 className="panel-title">
            Objects <span className="count-pill">{state.objects.length}</span>
          </h2>
          <div className="search">
            <SearchIcon size={16} className="search-icon" />
            <input
              className="input search-input"
              placeholder="Filter by name…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter objects by name"
            />
          </div>
        </div>

        {state.error && (
          <div className="list-error">
            <div className="alert alert-error">
              <WarningIcon size={17} />
              <span>{state.error}</span>
            </div>
            <button className="btn" type="button" onClick={load}>
              <RefreshIcon size={16} />
              Try again
            </button>
          </div>
        )}

        {!state.error && state.loading && (
          <div className="skeleton-rows" aria-label="Loading objects">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton-row">
                <span className="sk sk-orb" />
                <span className="sk sk-line" />
                <span className="sk sk-short" />
              </div>
            ))}
          </div>
        )}

        {!state.error && !state.loading && state.objects.length === 0 && (
          <div className="empty">
            <span className="empty-orb">
              <CapsuleIcon size={34} />
            </span>
            <h3>Your bucket is empty</h3>
            <p>
              Pack a folder of small files into a single sealed capsule. One object instead of hundreds — and the key
              never leaves the link.
            </p>
            <a className="btn btn-primary" href="#/new">
              <PlusIcon size={17} />
              Build your first capsule
            </a>
          </div>
        )}

        {!state.error && !state.loading && state.objects.length > 0 && (
          <div className="table-wrap">
            <table className="table vault-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="num">Size</th>
                  <th className="num">Billed</th>
                  <th>Modified</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((obj) => {
                  const capsule = isCapsuleKey(obj.key);
                  const entry = vault[obj.key];
                  const confirming = confirmKey === obj.key;
                  const busy = busyKey === obj.key;
                  return (
                    <tr key={obj.key}>
                      <td>
                        <div className="obj-name">
                          <span className={`obj-icon ${capsule ? 'is-capsule' : ''}`}>
                            {capsule ? <CapsuleIcon size={16} /> : <FileIcon size={16} />}
                          </span>
                          <div className="obj-text">
                            <span className="obj-key" title={obj.key}>
                              {obj.key}
                            </span>
                            {(capsule || entry) && (
                              <span className="obj-tags">
                                {capsule && <span className="badge badge-mint">capsule</span>}
                                {entry && entry.mode === MODE_KEY && <span className="badge badge-blue">key saved here</span>}
                                {entry && entry.mode === MODE_PASSPHRASE && (
                                  <span className="badge badge-amber">passphrase</span>
                                )}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="num mono-cell">{formatBytes(obj.size)}</td>
                      <td className="num mono-cell muted">{formatBilled(billedBytes(obj.size))}</td>
                      <td className="muted nowrap">{formatDate(obj.lastModified)}</td>
                      <td>
                        <div className="row-actions">
                          {confirming ? (
                            <>
                              <button
                                className="btn btn-danger btn-sm"
                                type="button"
                                onClick={() => doDelete(obj.key)}
                                disabled={busy}
                              >
                                {busy ? 'Deleting…' : 'Delete permanently'}
                              </button>
                              <button
                                className="icon-btn"
                                type="button"
                                onClick={() => setConfirmKey('')}
                                aria-label="Cancel delete"
                              >
                                <XIcon size={15} />
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                className="icon-btn"
                                type="button"
                                title={capsule ? 'Open capsule' : 'Download'}
                                aria-label={capsule ? 'Open capsule' : 'Download'}
                                onClick={() => openObject(obj)}
                                disabled={busy}
                              >
                                {capsule ? <UnlockIcon size={16} /> : <DownloadIcon size={16} />}
                              </button>
                              {capsule && (
                                <button
                                  className="icon-btn"
                                  type="button"
                                  title="Share link"
                                  aria-label="Share link"
                                  onClick={() => setShareTarget(obj)}
                                >
                                  <ShareIcon size={16} />
                                </button>
                              )}
                              <button
                                className="icon-btn danger"
                                type="button"
                                title="Delete"
                                aria-label="Delete"
                                onClick={() => setConfirmKey(obj.key)}
                              >
                                <TrashIcon size={16} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={5}>
                      <div className="no-match">No objects match “{query}”.</div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {!state.error && !state.loading && state.objects.length > 0 && (
          <div className="list-foot">
            <span>
              {filtered.length} of {state.objects.length} objects · {formatBytes(totals.raw)} real →{' '}
              {formatBilled(totals.billed)} billed
            </span>
            <span className="list-foot-note">Free tier also includes 10 GiB egress per month; presigned downloads count toward it.</span>
          </div>
        )}
      </div>

      {shareTarget && (
        <div className="modal-backdrop" role="presentation" onClick={() => setShareTarget(null)}>
          <div className="modal panel" role="dialog" aria-modal="true" aria-label="Share capsule" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <span className="mini-label">Share capsule</span>
                <h3>{shareTarget.key}</h3>
              </div>
              <button className="icon-btn" type="button" onClick={() => setShareTarget(null)} aria-label="Close">
                <XIcon size={17} />
              </button>
            </div>
            <SharePanel
              conn={conn}
              objectKey={shareTarget.key}
              mode={shareEntry ? shareEntry.mode : 'external'}
              keyB64={shareEntry ? shareEntry.keyB64 : null}
              notify={notify}
            />
          </div>
        </div>
      )}
    </div>
  );
}
