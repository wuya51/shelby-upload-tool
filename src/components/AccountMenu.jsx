import { useEffect, useRef, useState } from 'react';
import {
  GoogleError,
  SYNC_FILE_NAME,
  getDeploymentGoogleClientId,
  getGoogleClientId,
  googleDriveDelete,
  setGoogleClientId,
  signInWithGoogle,
  signOutGoogle,
} from '../lib/google.js';
import { getGoogleSession, isSyncEnabled, setSyncEnabled, subscribeStorage } from '../lib/storage.js';
import { getSyncStatus, initSync, pullAndMerge, stopSync, subscribeSync } from '../lib/sync.js';
import { copyText } from '../lib/clipboard.js';
import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  CopyIcon,
  GoogleIcon,
  SyncIcon,
  WarningIcon,
} from './Icons.jsx';

function clock(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export default function AccountMenu({ notify }) {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(() => getGoogleSession());
  const [clientId, setClientId] = useState(() => getGoogleClientId());
  const [envLocked] = useState(() => !!getDeploymentGoogleClientId());
  const [syncOn, setSyncOn] = useState(() => isSyncEnabled());
  const [status, setStatus] = useState(() => getSyncStatus());
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [editingId, setEditingId] = useState(false);
  const [draftId, setDraftId] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const wrapRef = useRef(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : '';

  /* Wire the sync bridge once, then mirror session / sync state into the menu. */
  useEffect(() => {
    initSync();
    const refresh = () => {
      setSession(getGoogleSession());
      setSyncOn(isSyncEnabled());
    };
    refresh();
    const offStorage = subscribeStorage((kind) => {
      if (kind === 'google' || kind === 'sync') refresh();
    });
    const offSync = subscribeSync((next) => {
      setStatus(next);
      if (next.state === 'error') refresh();
    });
    if (isSyncEnabled() && getGoogleSession()?.accessToken) pullAndMerge().catch(() => {});
    return () => {
      offStorage();
      offSync();
    };
  }, []);

  /* Open the menu from elsewhere in the app (e.g. the connect card). */
  useEffect(() => {
    const openMenu = () => setOpen(true);
    window.addEventListener('shelby:open-account', openMenu);
    return () => window.removeEventListener('shelby:open-account', openMenu);
  }, []);

  /* Dismiss on outside click or Escape. */
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const toggleOpen = () => {
    setOpen((o) => !o);
    setError('');
    setConfirmRemove(false);
  };

  const startEditId = () => {
    setDraftId(clientId);
    setEditingId(true);
    setError('');
  };

  const saveClientId = (e) => {
    e.preventDefault();
    const id = draftId.trim();
    if (!/^[0-9A-Za-z_-]+\.apps\.googleusercontent\.com$/.test(id)) {
      setError('That does not look like a Google OAuth Client ID — it ends with .apps.googleusercontent.com.');
      return;
    }
    setGoogleClientId(id);
    setClientId(id);
    setEditingId(false);
    setError('');
    notify('Google Client ID saved in this browser.', 'success');
  };

  const forgetClientId = () => {
    if (envLocked) return;
    setGoogleClientId('');
    setClientId('');
    setEditingId(false);
    setDraftId('');
    notify('Google Client ID removed from this browser.', 'info');
  };

  const doSignIn = async () => {
    setBusy('signin');
    setError('');
    try {
      const next = await signInWithGoogle();
      setSession(next);
      notify(next.profile?.email ? `Signed in as ${next.profile.email}.` : 'Signed in with Google.', 'success');
      if (isSyncEnabled()) {
        setBusy('sync');
        try {
          await pullAndMerge();
          notify('Drive backup resumed — saved connections and keys are in sync.', 'success');
        } catch (err) {
          setError(err?.message || 'Drive backup could not resume.');
        }
      }
    } catch (err) {
      setError(err instanceof GoogleError ? err.message : err?.message || 'Google sign-in failed.');
    } finally {
      setBusy('');
    }
  };

  const toggleSync = async (e) => {
    const next = e.target.checked;
    setError('');
    if (!next) {
      setSyncEnabled(false);
      setSyncOn(false);
      stopSync();
      notify('Drive backup paused. Local data and the existing Drive file are untouched.', 'info');
      return;
    }
    setSyncEnabled(true);
    setSyncOn(true);
    setBusy('sync');
    try {
      await pullAndMerge();
      notify('Drive backup is on — keys and saved connections sync to your private Drive folder.', 'success');
    } catch (err) {
      setSyncEnabled(false);
      setSyncOn(false);
      stopSync();
      setError(err?.message || 'Could not reach Google Drive.');
    } finally {
      setBusy('');
    }
  };

  const syncNow = async () => {
    setBusy('sync');
    setError('');
    try {
      await pullAndMerge();
      notify('Synced with Google Drive.', 'success');
    } catch (err) {
      setError(err?.message || 'Sync failed.');
    } finally {
      setBusy('');
    }
  };

  const removeBackup = async () => {
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setBusy('remove');
    setError('');
    try {
      setSyncEnabled(false);
      setSyncOn(false);
      stopSync();
      const removed = await googleDriveDelete(session);
      notify(
        removed ? `Deleted ${SYNC_FILE_NAME} from your Drive app folder.` : 'No Drive backup file was found.',
        removed ? 'success' : 'info',
      );
    } catch (err) {
      setError(err?.message || 'Could not delete the Drive backup.');
    } finally {
      setBusy('');
      setConfirmRemove(false);
    }
  };

  const doSignOut = async () => {
    setBusy('signout');
    setSyncEnabled(false);
    setSyncOn(false);
    stopSync();
    await signOutGoogle();
    setSession(null);
    setError('');
    setBusy('');
    notify('Signed out of Google. Local keys stay in this browser.', 'info');
  };

  const copyOrigin = async () => {
    const ok = await copyText(origin);
    if (ok) {
      setCopiedOrigin(true);
      setTimeout(() => setCopiedOrigin(false), 2000);
    } else {
      notify('Could not access the clipboard — select the origin and copy it manually.', 'warn');
    }
  };

  const email = session?.profile?.email || '';
  const name = session?.profile?.name || email || 'Google account';
  const initial = name.trim().charAt(0).toUpperCase() || 'G';
  const shortLabel = session ? email.split('@')[0] || 'Account' : 'Account';

  return (
    <div className="account-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`account-btn ${session ? 'is-in' : ''} ${syncOn && session ? 'is-syncing' : ''}`}
        onClick={toggleOpen}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={session ? `Account · ${email || name}` : 'Account & Google Drive backup'}
      >
        {session ? <span className="account-avatar">{initial}</span> : <GoogleIcon size={15} />}
        <span className="account-label">{shortLabel}</span>
        <ChevronDownIcon size={14} className="account-caret" />
      </button>

      {open && (
        <div className="account-menu panel" role="dialog" aria-label="Account and Google Drive backup">
          <div className="account-head">
            <span className="mini-label">Account</span>
            <p>Optional Google sign-in. Keys never touch a server of ours.</p>
          </div>

          {/* 1. No Client ID yet, or editing it */}
          {(!clientId || editingId) && (
            <div className="account-block">
              <strong>
                {clientId ? 'Change Google OAuth Client ID' : 'Sign in with Google'}
                <em>{clientId ? '' : ' — optional'}</em>
              </strong>
              <p>
                It identifies you and lets you back up saved connections and capsule keys to a private file in your own
                Google Drive. No backend needed — just a free OAuth Client ID from your Google Cloud project.
              </p>
              <ol className="mini-steps">
                <li>
                  In{' '}
                  <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">
                    Google Cloud → Credentials <ArrowUpRightIcon size={11} />
                  </a>
                  , create an <b>OAuth client ID</b> (type: Web application).
                </li>
                <li>
                  Add this origin under <b>Authorized JavaScript origins</b>:
                  <span className="origin-row">
                    <code className="origin-chip">{origin}</code>
                    <button type="button" className="icon-btn" onClick={copyOrigin} aria-label="Copy origin" title="Copy origin">
                      {copiedOrigin ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                    </button>
                  </span>
                </li>
                <li>
                  Enable the <b>Google Drive API</b> for the same project.
                </li>
                <li>Paste the Client ID here — it is stored only in this browser.</li>
              </ol>
              <form className="client-form" onSubmit={saveClientId}>
                <input
                  className="input mono small"
                  placeholder="1234…-abc.apps.googleusercontent.com"
                  value={draftId}
                  onChange={(e) => {
                    setDraftId(e.target.value);
                    if (error) setError('');
                  }}
                  aria-label="Google OAuth Client ID"
                  autoComplete="off"
                  spellCheck="false"
                />
                <button className="btn btn-primary btn-sm" type="submit" disabled={!draftId.trim()}>
                  Save
                </button>
              </form>
              {clientId ? (
                <div className="account-links">
                  <button type="button" className="link-btn" onClick={() => setEditingId(false)}>
                    Cancel
                  </button>
                  {!envLocked && !session && (
                    <button type="button" className="link-btn danger" onClick={forgetClientId}>
                      Remove Client ID from this browser
                    </button>
                  )}
                </div>
              ) : (
                <p className="account-fine">
                  No Client ID? Nothing is missing — connecting a bucket with an access key works fully without signing
                  in.
                </p>
              )}
            </div>
          )}

          {error && (
            <div className="alert alert-error" role="alert">
              <WarningIcon size={15} />
              <span>{error}</span>
            </div>
          )}

          {/* 2. Client ID ready, signed out */}
          {clientId && !session && !editingId && (
            <div className="account-block">
              <button type="button" className="btn btn-google btn-block" onClick={doSignIn} disabled={!!busy}>
                {busy === 'signin' ? (
                  <>
                    <span className="spinner" />
                    Opening Google…
                  </>
                ) : (
                  <>
                    <GoogleIcon size={17} />
                    Continue with Google
                  </>
                )}
              </button>
              <p className="account-fine">
                Signing in only identifies you. Nothing is uploaded until you turn on Drive backup — and use the same
                Google account as console.shelby.xyz, which still creates your access keys.
              </p>
              {!envLocked && (
                <div className="account-links">
                  <button type="button" className="link-btn" onClick={startEditId}>
                    Change Client ID
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 3. Signed in */}
          {session && !editingId && (
            <>
              <div className="account-profile">
                <span className="account-avatar account-avatar-lg">{initial}</span>
                <div className="account-id">
                  <strong>{name}</strong>
                  {email && <span>{email}</span>}
                </div>
              </div>

              <div className={`sync-card ${syncOn ? 'is-on' : ''}`}>
                <label className="sync-toggle">
                  <span className="sync-copy">
                    <strong>
                      <CloudIcon size={14} />
                      Back up to Google Drive
                    </strong>
                    <em>
                      Saved connections + capsule keys → {SYNC_FILE_NAME} in your private app folder.
                    </em>
                  </span>
                  <span className="switch">
                    <input
                      type="checkbox"
                      checked={syncOn}
                      onChange={toggleSync}
                      disabled={!!busy}
                      aria-label="Back up to Google Drive"
                    />
                    <span className="switch-track" aria-hidden="true">
                      <span className="switch-knob" />
                    </span>
                  </span>
                </label>

                {syncOn ? (
                  <div className="sync-state">
                    {status.state === 'syncing' && (
                      <>
                        <span className="spinner" />
                        <span>Syncing with Drive…</span>
                      </>
                    )}
                    {status.state === 'synced' && (
                      <>
                        <CheckIcon size={14} />
                        <span>Synced {clock(status.at)}</span>
                      </>
                    )}
                    {status.state === 'error' && (
                      <>
                        <WarningIcon size={14} />
                        <span className="sync-state-err">{status.error || 'Sync failed.'}</span>
                      </>
                    )}
                    {status.state === 'idle' && (
                      <>
                        <SyncIcon size={14} />
                        <span>Waiting for changes…</span>
                      </>
                    )}
                    <button type="button" className="link-btn" onClick={syncNow} disabled={!!busy}>
                      Sync now
                    </button>
                  </div>
                ) : (
                  <p className="sync-hint">
                    Off = local only. Switching it on pulls whatever this Google account already backed up from other
                    devices and pushes what is here.
                  </p>
                )}
              </div>

              {status.state === 'error' && !error && (
                <div className="alert alert-error" role="alert">
                  <WarningIcon size={15} />
                  <span>{status.error}</span>
                </div>
              )}

              <div className="account-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={doSignOut} disabled={!!busy}>
                  Sign out
                </button>
                {!envLocked && (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={startEditId} disabled={!!busy}>
                    Change Client ID
                  </button>
                )}
              </div>

              {!syncOn && (
                <div className="account-danger">
                  {confirmRemove ? (
                    <span>
                      Delete {SYNC_FILE_NAME} from your Drive?
                      <button type="button" className="link-btn danger" onClick={removeBackup} disabled={!!busy}>
                        {busy === 'remove' ? 'Deleting…' : 'Yes, delete'}
                      </button>
                      <button type="button" className="link-btn" onClick={() => setConfirmRemove(false)}>
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button type="button" className="link-btn danger" onClick={removeBackup}>
                      Delete the Drive backup file…
                    </button>
                  )}
                </div>
              )}

              <p className="account-fine">
                Google sessions last about an hour; you will be asked to sign in again. Local data always stays usable
                while signed out.
              </p>
            </>
          )}

          {/* signed in but editing the Client ID: show the remaining states above the form */}
          {session && editingId && (
            <p className="account-fine">You are still signed in — saving a new Client ID signs nothing out.</p>
          )}
        </div>
      )}
    </div>
  );
}
