import { useEffect, useRef, useState } from 'react';
import { EXPIRY_OPTIONS, buildShareLink } from '../lib/share.js';
import { presignGetUrl, friendlyS3Error } from '../lib/s3.js';
import { MODE_KEY, MODE_NONE, MODE_PASSPHRASE } from '../lib/capsule.js';
import { formatDate } from '../lib/format.js';
import { copyText } from '../lib/clipboard.js';
import { ClockIcon, CopyIcon, CheckIcon, ShieldIcon, WarningIcon } from './Icons.jsx';

const DEFAULT_EXPIRY = 604800; // 7 days

export default function SharePanel({ conn, objectKey, mode, keyB64, notify }) {
  const [expiry, setExpiry] = useState(DEFAULT_EXPIRY);
  const [state, setState] = useState({ loading: true, link: '', error: '', expiresAt: null });
  const [copied, setCopied] = useState('');
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = ++seqRef.current;
    setState({ loading: true, link: '', error: '', expiresAt: null });
    setCopied('');
    (async () => {
      try {
        const presignedUrl = await presignGetUrl(conn, objectKey, expiry);
        if (seq !== seqRef.current) return;
        const link = buildShareLink({
          presignedUrl,
          keyB64: mode === MODE_KEY ? keyB64 : null,
        });
        setState({
          loading: false,
          link,
          error: '',
          expiresAt: new Date(Date.now() + expiry * 1000).toISOString(),
        });
      } catch (err) {
        if (seq !== seqRef.current) return;
        setState({ loading: false, link: '', error: friendlyS3Error(err), expiresAt: null });
      }
    })();
  }, [conn, objectKey, expiry, mode, keyB64]);

  const handleCopy = async (what) => {
    const text = what === 'key' ? keyB64 : state.link;
    if (!text) return;
    const ok = await copyText(text);
    if (ok) {
      setCopied(what);
      notify(what === 'key' ? 'Decryption key copied.' : 'Share link copied.', 'success');
      setTimeout(() => setCopied((c) => (c === what ? '' : c)), 2200);
    } else {
      notify('Could not access the clipboard — select the text and copy it manually.', 'warn');
    }
  };

  const isExternal = mode !== MODE_NONE && mode !== MODE_KEY && mode !== MODE_PASSPHRASE;
  const note =
    mode === MODE_KEY
      ? 'Zero-knowledge: everything after # is the signed link and the decryption key — a browser never sends a URL fragment to any server. Treat the link itself like a password.'
      : mode === MODE_PASSPHRASE
        ? 'The link carries only a signed download URL. Whoever opens it will be asked for the passphrase you chose.'
        : isExternal
          ? 'This capsule was not created on this device, so its key is not stored here. The link carries only a signed URL — your recipient will also need the key or passphrase.'
          : 'This capsule is not encrypted — anyone with the link can read it until the link expires.';

  return (
    <div className="share-panel">
      <div className="share-controls">
        <span className="mini-label">Link access</span>
        <div className="seg" role="tablist" aria-label="Link expiry">
          {EXPIRY_OPTIONS.map((o) => (
            <button
              key={o.seconds}
              type="button"
              role="tab"
              aria-selected={expiry === o.seconds}
              className={`seg-btn ${expiry === o.seconds ? 'is-on' : ''}`}
              onClick={() => setExpiry(o.seconds)}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      {state.loading && <div className="link-skeleton" aria-label="Signing link" />}

      {!state.loading && state.error && (
        <div className="alert alert-error">
          <WarningIcon size={16} />
          <span>{state.error}</span>
        </div>
      )}

      {!state.loading && !state.error && (
        <>
          <div className="link-box" onClick={() => handleCopy('link')} title="Click to copy">
            <code>{state.link}</code>
          </div>
          <div className="share-actions">
            <button type="button" className="btn btn-primary" onClick={() => handleCopy('link')}>
              {copied === 'link' ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
              {copied === 'link' ? 'Copied' : 'Copy share link'}
            </button>
            {mode === MODE_KEY && keyB64 && (
              <button type="button" className="btn" onClick={() => handleCopy('key')}>
                {copied === 'key' ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
                {copied === 'key' ? 'Copied' : 'Copy key only'}
              </button>
            )}
            <span className="expiry-hint">
              <ClockIcon size={13} />
              Valid until {formatDate(state.expiresAt)}
            </span>
          </div>
        </>
      )}

      <div className={`alert ${mode === MODE_NONE ? 'alert-warn' : 'alert-info'}`}>
        <ShieldIcon size={16} />
        <span>{note}</span>
      </div>
      <p className="share-foot">
        Only the link expires — the capsule stays in your bucket permanently. Re-issue a fresh link from the vault at
        any time.
      </p>
    </div>
  );
}
