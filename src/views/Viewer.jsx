import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MODE_KEY,
  MODE_PASSPHRASE,
  openCapsule,
  verifyFiles,
  parseHeader,
  basename,
} from '../lib/capsule.js';
import { fetchPresignedBytes } from '../lib/s3.js';
import { parseViewerParams } from '../lib/share.js';
import { formatBytes, formatDate } from '../lib/format.js';
import { downloadBlob } from '../lib/clipboard.js';
import {
  CapsuleIcon,
  CheckIcon,
  ClockIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  KeyIcon,
  LockIcon,
  ShieldIcon,
  UnlockIcon,
  WarningIcon,
} from '../components/Icons.jsx';

function ProgressCard({ title, detail, loaded, total, note }) {
  const pct = total > 0 ? Math.min(100, (loaded / total) * 100) : 0;
  return (
    <div className="viewer">
      <div className="panel viewer-card is-center">
        <div className="stage-orbit small" aria-hidden="true">
          <span className="ring r1" />
          <span className="ring r2" />
          <span className="core">
            <CapsuleIcon size={26} />
          </span>
        </div>
        <h2>{title}</h2>
        <p className="stage-detail">{detail}</p>
        <div className={`progress ${total > 0 ? '' : 'is-indeterminate'}`}>
          <div className="progress-fill" style={{ width: total > 0 ? `${pct}%` : '100%' }} />
        </div>
        <div className="stage-meta">
          <span>
            {formatBytes(loaded)}
            {total > 0 ? ` / ${formatBytes(total)}` : ''}
          </span>
          {note && <span className="mono-chip">{note}</span>}
        </div>
      </div>
    </div>
  );
}

export default function Viewer({ query }) {
  const params = useMemo(() => parseViewerParams(query), [query]);
  const [stage, setStage] = useState('fetching'); // fetching | credential | opening | ready | error
  const [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const [error, setError] = useState(null);
  const [data, setData] = useState(null);
  const [needCred, setNeedCred] = useState(null);
  const [credential, setCredential] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [verification, setVerification] = useState({});
  const [verifySummary, setVerifySummary] = useState({ done: 0, total: 0, ok: 0, failed: 0 });
  const [verifyPending, setVerifyPending] = useState(false);

  const bufferRef = useRef(null);
  const headerRef = useRef(null);
  const runRef = useRef(0);

  const decryptCapsule = async (creds, runId) => {
    const buf = bufferRef.current;
    if (!buf) return;
    setStage('opening');
    setProgress({ loaded: 0, total: buf.byteLength });
    try {
      const opened = await openCapsule(buf, {
        ...creds,
        onProgress: ({ done, total }) => {
          if (runId === runRef.current) setProgress({ loaded: done, total });
        },
      });
      if (runId !== runRef.current) return;

      setData(opened);
      setNeedCred(null);
      setStage('ready');
      setVerifyPending(true);
      setVerification(Object.fromEntries(opened.files.map((f) => [f.path, 'pending'])));
      setVerifySummary({ done: 0, total: opened.files.length, ok: 0, failed: 0 });

      const results = await verifyFiles(opened.files);
      if (runId !== runRef.current) return;
      const map = {};
      let ok = 0;
      let failed = 0;
      for (const r of results) {
        map[r.path] = r.ok ? 'ok' : 'fail';
        if (r.ok) ok++;
        else failed++;
      }
      setVerification(map);
      setVerifySummary({ done: results.length, total: results.length, ok, failed });
      setVerifyPending(false);
    } catch (err) {
      if (runId !== runRef.current) return;
      if (err && ['KEY_REQUIRED', 'BAD_KEY', 'PASSPHRASE_REQUIRED'].includes(err.code)) {
        const wantPass = headerRef.current?.mode === MODE_PASSPHRASE || err.code === 'PASSPHRASE_REQUIRED';
        setNeedCred((prev) => ({
          type: wantPass ? 'passphrase' : 'key',
          title:
            err.code === 'BAD_KEY'
              ? 'That did not unlock the capsule'
              : prev?.title || (wantPass ? 'This capsule is locked' : 'This capsule is sealed'),
          text:
            prev?.text ||
            (wantPass
              ? 'Enter the passphrase the sender shared with you. It never leaves this browser.'
              : 'Paste the decryption key that came with the link. It never leaves this browser.'),
          error: err.message,
        }));
        setStage('credential');
      } else {
        setError({
          title: 'Could not open this capsule',
          message: err?.message || 'The data is damaged or is not a Shelby Capsule.',
        });
        setStage('error');
      }
    }
  };

  useEffect(() => {
    const runId = ++runRef.current;
    bufferRef.current = null;
    headerRef.current = null;
    setData(null);
    setError(null);
    setNeedCred(null);
    setCredential('');
    setPassphrase('');
    setVerification({});
    setVerifyPending(false);

    (async () => {
      if (!params.url) {
        setError({
          title: 'No capsule link in this URL',
          message: 'A capsule link carries a signed capsule URL after the #. Open the complete link the sender gave you.',
        });
        setStage('error');
        return;
      }
      setStage('fetching');
      setProgress({ loaded: 0, total: 0 });
      try {
        const bytes = await fetchPresignedBytes(params.url, (loaded, total) => {
          if (runId === runRef.current) setProgress({ loaded, total });
        });
        if (runId !== runRef.current) return;
        bufferRef.current = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const header = parseHeader(bytes);
        headerRef.current = header;

        if (!header.encrypted) {
          await decryptCapsule({}, runId);
        } else if (header.mode === MODE_KEY) {
          if (params.key) {
            await decryptCapsule({ keyB64: params.key }, runId);
          } else {
            setNeedCred({
              type: 'key',
              title: 'This capsule is sealed',
              text: 'Paste the decryption key that came with the link. It never leaves this browser.',
            });
            setStage('credential');
          }
        } else if (header.mode === MODE_PASSPHRASE) {
          setNeedCred({
            type: 'passphrase',
            title: 'This capsule is locked',
            text: 'Enter the passphrase the sender shared with you. It never leaves this browser.',
          });
          setStage('credential');
        } else {
          throw new Error('Unsupported capsule protection.');
        }
      } catch (err) {
        if (runId !== runRef.current) return;
        const title =
          err?.code === 'EXPIRED'
            ? 'This share link has expired'
            : err?.code === 'MISSING'
              ? 'Capsule not found'
              : err?.code === 'NETWORK'
                ? 'Could not reach Shelby'
                : 'Could not load this capsule';
        setError({ title, message: err?.message || 'Unexpected error.', code: err?.code });
        setStage('error');
      }
    })();
  }, [params.url, params.key]);

  const submitCredential = (e) => {
    e.preventDefault();
    const runId = runRef.current;
    if (needCred?.type === 'passphrase') {
      if (!passphrase) return;
      decryptCapsule({ passphrase }, runId);
    } else {
      if (!credential.trim()) return;
      decryptCapsule({ keyB64: credential.trim() }, runId);
    }
  };

  /* ------------------------------ rendering ----------------------------- */

  if (stage === 'fetching') {
    return (
      <ProgressCard
        title="Fetching sealed capsule"
        detail="Downloading the object straight from Shelby through its presigned link…"
        loaded={progress.loaded}
        total={progress.total}
        note="no credentials needed"
      />
    );
  }

  if (stage === 'opening') {
    return (
      <ProgressCard
        title="Unsealing capsule"
        detail="Decrypting AES-256-GCM chunks inside your browser…"
        loaded={progress.loaded}
        total={progress.total}
        note="stay on this tab"
      />
    );
  }

  if (stage === 'credential') {
    const isPass = needCred?.type === 'passphrase';
    return (
      <div className="viewer">
        <div className="panel viewer-card credential-card">
          <span className="lock-orb">{isPass ? <LockIcon size={28} /> : <KeyIcon size={28} />}</span>
          <span className="eyebrow eyebrow-plain">
            <ShieldIcon size={12} />
            Zero-knowledge access
          </span>
          <h1>{needCred?.title || 'This capsule is sealed'}</h1>
          <p className="lede small">{needCred?.text}</p>
          <form className="form-stack" onSubmit={submitCredential}>
            {isPass ? (
              <div className="input-wrap">
                <input
                  className="input input-has-btn"
                  type={showPass ? 'text' : 'password'}
                  placeholder="Passphrase"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  autoFocus
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="input-btn"
                  onClick={() => setShowPass((s) => !s)}
                  aria-label={showPass ? 'Hide passphrase' : 'Show passphrase'}
                >
                  {showPass ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                </button>
              </div>
            ) : (
              <input
                className="input mono"
                placeholder="Paste decryption key (base64url)"
                value={credential}
                onChange={(e) => setCredential(e.target.value)}
                autoFocus
                autoComplete="off"
                spellCheck="false"
              />
            )}
            {needCred?.error && (
              <div className="alert alert-error" role="alert">
                <WarningIcon size={16} />
                <span>{needCred.error}</span>
              </div>
            )}
            <button className="btn btn-primary btn-lg btn-block" type="submit">
              <UnlockIcon size={17} />
              Unlock capsule
            </button>
          </form>
          <p className="fineprint">
            <ShieldIcon size={13} />
            Decryption happens in this tab with WebCrypto. Nothing you type here is sent to any server.
          </p>
        </div>
      </div>
    );
  }

  if (stage === 'error') {
    return (
      <div className="viewer">
        <div className="panel viewer-card is-center">
          <span className="stage-orb is-error">
            <WarningIcon size={30} />
          </span>
          <span className="eyebrow eyebrow-plain">
            <WarningIcon size={12} />
            Link unavailable
          </span>
          <h1>{error?.title || 'Could not open this capsule'}</h1>
          <p className="lede small">{error?.message}</p>
          {error?.code === 'EXPIRED' && (
            <div className="alert alert-info">
              <ClockIcon size={16} />
              <span>Capsules never expire — only links do. Ask the sender to re-issue a fresh link from their vault.</span>
            </div>
          )}
          <div className="result-actions centered">
            <a className="btn btn-primary" href="#/new">
              <CapsuleIcon size={16} />
              Create your own capsule
            </a>
          </div>
        </div>
      </div>
    );
  }

  /* -------------------------------- ready ------------------------------- */

  const files = data?.files || [];
  const totalSize = files.reduce((a, f) => a + f.size, 0);
  const allVerified =
    !verifyPending && verifySummary.total > 0 && verifySummary.failed === 0 && verifySummary.ok === verifySummary.total;
  const anyFailed = verifySummary.failed > 0;
  const modeLabel = data?.encrypted
    ? data.mode === MODE_PASSPHRASE
      ? 'Sealed · passphrase'
      : 'Sealed · link key'
    : 'Open capsule';

  return (
    <div className="viewer">
      <div className="panel viewer-hero">
        <div className="viewer-hero-top">
          <div>
            <span className="eyebrow eyebrow-plain">
              <span className="dot" />
              Capsule unsealed
            </span>
            <h1>{data.manifest.name}</h1>
            <p className="sub">
              {files.length} file{files.length === 1 ? '' : 's'} · {formatBytes(totalSize)} · created{' '}
              {formatDate(data.manifest.createdAt)}
            </p>
          </div>
          <div className="hero-badges">
            <span className={`badge badge-lg ${data.encrypted ? 'badge-mint' : 'badge-amber'}`}>
              {data.encrypted ? <LockIcon size={13} /> : <UnlockIcon size={13} />}
              {modeLabel}
            </span>
            <span className="badge badge-lg badge-blue">
              <ShieldIcon size={13} />
              zero-knowledge delivery
            </span>
          </div>
        </div>

        <div
          className={`verify-bar ${allVerified ? 'is-ok' : anyFailed ? 'is-fail' : ''}`}
          role="status"
          aria-live="polite"
        >
          {anyFailed ? (
            <WarningIcon size={16} />
          ) : allVerified ? (
            <CheckIcon size={16} />
          ) : (
            <span className="spinner sm" />
          )}
          <span>
            {anyFailed
              ? `Integrity check failed on ${verifySummary.failed} file${verifySummary.failed === 1 ? '' : 's'}`
              : allVerified
                ? `SHA-256 manifest verified · ${verifySummary.ok}/${verifySummary.total} files intact`
                : `Verifying SHA-256 integrity of decrypted files · ${verifySummary.done}/${verifySummary.total}`}
          </span>
        </div>
      </div>

      <div className="panel list-panel">
        <div className="table-wrap">
          <table className="table viewer-table">
            <thead>
              <tr>
                <th>File</th>
                <th className="num">Size</th>
                <th>Integrity</th>
                <th aria-label="Download" />
              </tr>
            </thead>
            <tbody>
              {files.map((f) => {
                const v = verification[f.path] || 'pending';
                const status =
                  v === 'ok' ? (
                    <span className="badge badge-mint">
                      <CheckIcon size={11} />
                      verified
                    </span>
                  ) : v === 'fail' ? (
                    <span className="badge badge-rose">
                      <WarningIcon size={11} />
                      mismatch
                    </span>
                  ) : (
                    <span className="badge badge-dim">checking…</span>
                  );
                return (
                  <tr key={f.path}>
                    <td>
                      <div className="obj-name">
                        <span className="obj-icon">
                          <FileIcon size={16} />
                        </span>
                        <div className="obj-text">
                          <span className="obj-key" title={f.path}>
                            {f.path}
                          </span>
                          <span className="obj-meta">{f.mime}</span>
                          <span className="obj-mobile-status">{status}</span>
                        </div>
                      </div>
                    </td>
                    <td className="num mono-cell">{formatBytes(f.size)}</td>
                    <td>{status}</td>
                    <td>
                      <div className="row-actions">
                        <button
                          className="btn btn-sm viewer-dl"
                          type="button"
                          onClick={() => downloadBlob(f.blob, basename(f.path))}
                          aria-label={`Download ${basename(f.path)}`}
                        >
                          <DownloadIcon size={15} />
                          <span className="viewer-dl-label">Download</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <p className="viewer-foot">
        <ShieldIcon size={14} />
        Decrypted entirely in your browser. The key was read from the URL #fragment and never crossed the network.{' '}
        <a href="#/new">Ship your own capsule →</a>
      </p>
    </div>
  );
}
