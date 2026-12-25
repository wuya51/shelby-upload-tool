import { useMemo, useRef, useState } from 'react';
import {
  MODE_KEY,
  MODE_NONE,
  MODE_PASSPHRASE,
  createCapsule,
  normalizePath,
  slugify,
  estimateCapsuleSize,
  billingSummary,
} from '../lib/capsule.js';
import { uploadCapsule, presignGetUrl, friendlyS3Error } from '../lib/s3.js';
import { buildShareLink } from '../lib/share.js';
import { formatBytes, formatBilled, formatPercent } from '../lib/format.js';
import { putVaultItem } from '../lib/storage.js';
import SharePanel from '../components/SharePanel.jsx';
import {
  ArrowRightIcon,
  CapsuleIcon,
  CheckIcon,
  EyeIcon,
  EyeOffIcon,
  FileIcon,
  FolderIcon,
  KeyIcon,
  LockIcon,
  PlusIcon,
  SparkleIcon,
  UnlockIcon,
  UploadIcon,
  WarningIcon,
  XIcon,
} from '../components/Icons.jsx';

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const randomSuffix = () => {
  const b = new Uint8Array(2);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};
const defaultCapsuleName = () => `capsule-${new Date().toISOString().slice(0, 10)}`;

const STAGE_TITLES = {
  packing: 'Hashing files into the manifest',
  sealing: 'Encrypting the capsule',
  uploading: 'Shipping the capsule to Shelby',
};

async function walkEntry(entry, prefix, out) {
  if (!entry) return;
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    out.push({ path: prefix ? `${prefix}/${file.name}` : file.name, file });
    return;
  }
  if (entry.isDirectory) {
    const reader = entry.createReader();
    const dirPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    for (;;) {
      const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!batch || batch.length === 0) break;
      for (const child of batch) await walkEntry(child, dirPrefix, out);
    }
  }
}

async function filesFromDataTransfer(dt) {
  const out = [];
  const items = dt.items ? Array.from(dt.items) : [];
  // Read directory entries synchronously: DataTransfer items are invalidated after the first await.
  const entries = items
    .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
    .filter(Boolean);
  if (entries.length > 0) {
    for (const entry of entries) await walkEntry(entry, '', out);
  }
  if (out.length === 0 && dt.files) {
    for (const file of Array.from(dt.files)) out.push({ path: file.webkitRelativePath || file.name, file });
  }
  return out;
}

export default function Builder({ conn, notify }) {
  const [items, setItems] = useState([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const [name, setName] = useState(defaultCapsuleName);
  const [mode, setMode] = useState(MODE_KEY);
  const [passphrase, setPassphrase] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [phase, setPhase] = useState(null);
  const [result, setResult] = useState(null);

  const fileRef = useRef(null);
  const dirRef = useRef(null);

  const addEntries = (list) => {
    if (!list || list.length === 0) return;
    const prev = itemsRef.current;
    const seen = new Set(prev.map((i) => i.path));
    const next = [...prev];
    let skipped = 0;
    for (const it of list) {
      const path = normalizePath(it.path || it.file?.name || 'file');
      if (seen.has(path)) {
        skipped++;
        continue;
      }
      seen.add(path);
      next.push({ id: newId(), path, file: it.file, size: it.file.size });
    }
    itemsRef.current = next;
    setItems(next);
    if (skipped > 0) notify(`${skipped} duplicate path${skipped === 1 ? '' : 's'} skipped.`, 'warn');
  };

  const clearItems = () => {
    itemsRef.current = [];
    setItems([]);
  };

  const removeItem = (id) => {
    const next = itemsRef.current.filter((i) => i.id !== id);
    itemsRef.current = next;
    setItems(next);
  };

  const onPickFiles = (e) => {
    const list = Array.from(e.target.files || []).map((f) => ({ path: f.name, file: f }));
    addEntries(list);
    e.target.value = '';
  };

  const onPickFolder = (e) => {
    const list = Array.from(e.target.files || []).map((f) => ({
      path: f.webkitRelativePath || f.name,
      file: f,
    }));
    addEntries(list);
    e.target.value = '';
  };

  const onDrop = async (e) => {
    e.preventDefault();
    setDragOver(false);
    if (!e.dataTransfer) return;
    try {
      const list = await filesFromDataTransfer(e.dataTransfer);
      addEntries(list);
    } catch {
      notify('Could not read that drop. Try the “Choose files” button instead.', 'warn');
    }
  };

  const onDragOver = (e) => {
    e.preventDefault();
    if (!dragOver) setDragOver(true);
  };

  const onDragLeave = (e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setDragOver(false);
  };

  /* ------------------------------ billing ------------------------------ */

  const sizes = useMemo(() => items.map((i) => i.size), [items]);
  const totalRaw = useMemo(() => sizes.reduce((a, b) => a + b, 0), [sizes]);
  const estCapsuleSize = useMemo(
    () => estimateCapsuleSize(totalRaw, items.length, mode !== MODE_NONE),
    [totalRaw, items.length, mode],
  );
  const bill = useMemo(() => billingSummary(sizes, estCapsuleSize), [sizes, estCapsuleSize]);
  const saving = bill.saved > 0;
  const maxShare = Math.max(bill.shareLoose, bill.shareCapsule, 0.000001);
  const looseW = Math.max(2, (bill.shareLoose / maxShare) * 100);
  const capsW = Math.max(2, (bill.shareCapsule / maxShare) * 100);

  /* ------------------------------- build ------------------------------- */

  const handleBuild = async () => {
    if (items.length === 0) {
      notify('Add some files first.', 'warn');
      return;
    }
    if (mode === MODE_PASSPHRASE && passphrase.length < 8) {
      notify('Use a passphrase of at least 8 characters.', 'warn');
      return;
    }
    setResult(null);
    setPhase({ kind: 'work', stage: 'packing', progress: 0, detail: 'Reading files…' });

    try {
      const built = await createCapsule({
        files: items.map((i) => ({ path: i.path, file: i.file })),
        name,
        mode,
        passphrase,
        onProgress: ({ phase: p, done, total, label }) => {
          setPhase({
            kind: 'work',
            stage: p,
            progress: total ? done / total : 0,
            detail:
              p === 'packing'
                ? `Hashing ${label || ''}`
                : `AES-256-GCM · ${formatBytes(done)} / ${formatBytes(total)}`,
          });
        },
      });

      const objectKey = `${slugify(name)}-${randomSuffix()}.sbcap`;
      setPhase({ kind: 'work', stage: 'uploading', progress: 0, detail: 'Opening a connection to Shelby…' });

      const up = await uploadCapsule(conn, objectKey, built.blob, ({ loaded, total, indeterminate, parts }) => {
        setPhase({
          kind: 'work',
          stage: 'uploading',
          progress: total ? loaded / total : 0,
          indeterminate: !!indeterminate,
          detail: indeterminate
            ? 'Single object upload — streaming to Shelby'
            : `Multipart upload · part ${parts || 1} · ${formatBytes(loaded)} / ${formatBytes(total)}`,
        });
      });

      putVaultItem(objectKey, {
        mode: built.mode,
        keyB64: built.linkKeyB64,
        name: built.manifest.name,
        size: built.blob.size,
      });

      const presignedUrl = await presignGetUrl(conn, objectKey, 604800);
      const shareLink = buildShareLink({
        presignedUrl,
        keyB64: built.linkKeyB64,
      });

      setPhase(null);
      setResult({
        objectKey,
        shareLink,
        keyB64: built.linkKeyB64,
        mode: built.mode,
        manifest: built.manifest,
        capsuleSize: built.blob.size,
        multipart: up.multipart,
        parts: up.parts,
        bill: billingSummary(sizes, built.blob.size),
      });
      notify('Capsule sealed and shipped to Shelby.', 'success');
    } catch (err) {
      setPhase({ kind: 'error', error: friendlyS3Error(err) });
    }
  };

  const resetAll = () => {
    setResult(null);
    setPhase(null);
    clearItems();
    setName(defaultCapsuleName());
    setPassphrase('');
    setMode(MODE_KEY);
  };

  /* ----------------------------- no bucket ----------------------------- */

  if (!conn) {
    return (
      <div className="builder">
        <div className="page-head">
          <div>
            <span className="eyebrow eyebrow-plain">
              <CapsuleIcon size={13} />
              New capsule
            </span>
            <h1>Connect a bucket first</h1>
            <p className="sub">Capsules are shipped straight from your browser to Shelby with your own access key.</p>
          </div>
          <div className="head-actions">
            <a className="btn btn-primary" href="#/">
              <ArrowRightIcon size={17} />
              Go to connect
            </a>
          </div>
        </div>
      </div>
    );
  }

  /* --------------------------- success screen -------------------------- */

  if (result) {
    const b = result.bill;
    return (
      <div className="builder result">
        <div className="panel result-hero">
          <span className="result-badge">
            <CheckIcon size={28} />
          </span>
          <div>
            <span className="eyebrow eyebrow-plain">
              <span className="dot" />
              Capsule shipped
            </span>
            <h1>{result.manifest.name}</h1>
            <p className="sub">
              {result.manifest.files.length} file{result.manifest.files.length === 1 ? '' : 's'} ·{' '}
              {formatBytes(result.capsuleSize)} · {result.multipart ? `${result.parts} parts` : 'single object'} ·{' '}
              <code className="mono-chip">{result.objectKey}</code>
            </p>
          </div>
        </div>

        <div className="stat-grid result-stats">
          <div className="stat-card">
            <span className="stat-label">As loose files</span>
            <div className="stat-value">{formatBilled(b.looseBilled)}</div>
            <p className="stat-note">
              {b.count} object{b.count === 1 ? '' : 's'} × 10 MiB minimum
            </p>
          </div>
          <div className="stat-card">
            <span className="stat-label">As one capsule</span>
            <div className="stat-value">{formatBilled(b.capsuleBilled)}</div>
            <p className="stat-note">1 object · {formatBytes(result.capsuleSize)} real bytes</p>
          </div>
          <div className="stat-card">
            <span className="stat-label">Free-tier impact</span>
            <div className={`stat-value ${b.saved > 0 ? 'is-good' : b.saved === 0 ? '' : 'is-warn'}`}>
              {b.saved > 0 ? `− ${formatBilled(b.saved)}` : b.saved === 0 ? '± 0.0 MiB' : `+ ${formatBilled(-b.saved)}`}
            </div>
            <p className="stat-note">
              {formatPercent(b.shareLoose)} → {formatPercent(b.shareCapsule)} of the 10 GiB monthly plan
            </p>
          </div>
        </div>

        <div className="panel panel-pad share-card">
          <h2 className="panel-title">
            <KeyIcon size={17} />
            Share this capsule
          </h2>
          <p className="share-lede">
            Send the link. The recipient opens it in any browser — no Shelby account, no tools, nothing installed.
          </p>
          <SharePanel
            conn={conn}
            objectKey={result.objectKey}
            mode={result.mode}
            keyB64={result.keyB64}
            notify={notify}
          />
        </div>

        <div className="result-actions">
          <a className="btn btn-primary btn-lg" href={result.shareLink}>
            <UnlockIcon size={17} />
            Open capsule
          </a>
          <button className="btn btn-lg" type="button" onClick={resetAll}>
            <PlusIcon size={17} />
            New capsule
          </button>
          <a className="btn btn-ghost btn-lg" href="#/">
            Back to vault
          </a>
        </div>
      </div>
    );
  }

  /* ----------------------------- busy / error -------------------------- */

  if (phase) {
    const isError = phase.kind === 'error';
    return (
      <div className="builder">
        <div className="page-head">
          <div>
            <span className="eyebrow eyebrow-plain">
              <CapsuleIcon size={13} />
              {isError ? 'Upload interrupted' : 'Building capsule'}
            </span>
            <h1>{isError ? 'Something blocked the shipping.' : 'Sealing your capsule…'}</h1>
            <p className="sub">Everything happens in this tab — keep it open until the capsule lands.</p>
          </div>
        </div>

        <div className="panel stage-panel">
          {isError ? (
            <div className="stage-error">
              <span className="stage-orb is-error">
                <WarningIcon size={30} />
              </span>
              <h3>We could not finish this capsule</h3>
              <div className="alert alert-error" role="alert">
                <WarningIcon size={16} />
                <span>{phase.error}</span>
              </div>
              <p className="stage-hint">
                Your files are still here. Nothing partial was kept on Shelby — fix the issue and seal again.
              </p>
              <div className="stage-actions">
                <button className="btn btn-primary btn-lg" type="button" onClick={() => setPhase(null)}>
                  Back to builder
                </button>
              </div>
            </div>
          ) : (
            <div className="stage-work">
              <div className="stage-orbit" aria-hidden="true">
                <span className="ring r1" />
                <span className="ring r2" />
                <span className="core">
                  <CapsuleIcon size={32} />
                </span>
              </div>
              <h2>{STAGE_TITLES[phase.stage] || 'Working'}</h2>
              <p className="stage-detail">{phase.detail}</p>
              <div className={`progress ${phase.indeterminate ? 'is-indeterminate' : ''}`}>
                <div className="progress-fill" style={{ width: `${Math.round((phase.progress || 0) * 100)}%` }} />
              </div>
              <div className="stage-meta">
                <span>{phase.indeterminate ? 'uploading…' : `${Math.round((phase.progress || 0) * 100)}%`}</span>
                <span className="mono-chip">{name}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ------------------------------- builder ----------------------------- */

  return (
    <div className="builder">
      <div className="page-head">
        <div>
          <span className="eyebrow eyebrow-plain">
            <CapsuleIcon size={13} />
            New capsule
          </span>
          <h1>Pack it. Seal it. Ship it.</h1>
          <p className="sub">
            One object on Shelby, one link to share — every byte sealed and unsealed inside the browser.
          </p>
        </div>
      </div>

      <div className="builder-grid">
        <section className="panel drop-panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <FolderIcon size={16} />
              Files to pack
              <span className="count-pill">{items.length}</span>
            </h2>
            {items.length > 0 && (
              <button className="btn btn-ghost btn-sm" type="button" onClick={clearItems}>
                Clear all
              </button>
            )}
          </div>

          <div
            className={`dropzone ${dragOver ? 'is-drag' : ''}`}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            onClick={() => fileRef.current?.click()}
          >
            <span className="drop-orb">{dragOver ? <SparkleIcon size={26} /> : <UploadIcon size={26} />}</span>
            <strong>{dragOver ? 'Release to add them' : 'Drop files or a folder here'}</strong>
            <span className="drop-sub">Folders keep their structure · everything is hashed and sealed locally</span>
            <div className="drop-actions">
              <button
                className="btn btn-sm"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fileRef.current?.click();
                }}
              >
                Choose files
              </button>
              <button
                className="btn btn-sm"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  dirRef.current?.click();
                }}
              >
                Choose folder
              </button>
            </div>
          </div>
          <input ref={fileRef} type="file" multiple hidden onChange={onPickFiles} />
          <input ref={dirRef} type="file" hidden webkitdirectory="" directory="" onChange={onPickFolder} />

          {items.length > 0 && (
            <div className="file-list">
              {items.map((it) => (
                <div className="file-row" key={it.id}>
                  <span className="obj-icon">
                    <FileIcon size={15} />
                  </span>
                  <div className="file-info">
                    <div className="file-name" title={it.path}>
                      {it.path}
                    </div>
                    <div className="file-meta">{formatBytes(it.size)}</div>
                  </div>
                  <button
                    className="icon-btn danger"
                    type="button"
                    onClick={() => removeItem(it.id)}
                    aria-label={`Remove ${it.path}`}
                  >
                    <XIcon size={15} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <aside className="panel plan-panel">
          <div>
            <h2 className="panel-title">
              <SparkleIcon size={16} />
              Capsule plan
            </h2>
            <p className="plan-sub">Live billing preview as you add files</p>
          </div>

          <div className="field">
            <label htmlFor="cap-name">Capsule name</label>
            <input
              id="cap-name"
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              placeholder="my-dataset"
            />
          </div>

          <div className="field">
            <label>Protection</label>
            <div className="tiles">
              <button
                type="button"
                className={`tile ${mode === MODE_KEY ? 'is-on' : ''}`}
                onClick={() => setMode(MODE_KEY)}
                aria-pressed={mode === MODE_KEY}
              >
                <span className="tile-icon">
                  <KeyIcon size={16} />
                </span>
                <span className="tile-body">
                  <span className="tile-title">
                    Link key <span className="badge badge-mint">Recommended</span>
                  </span>
                  <span className="tile-desc">
                    AES-256-GCM with a random 256-bit key carried in the link&apos;s #fragment.
                  </span>
                </span>
              </button>

              <button
                type="button"
                className={`tile ${mode === MODE_PASSPHRASE ? 'is-on' : ''}`}
                onClick={() => setMode(MODE_PASSPHRASE)}
                aria-pressed={mode === MODE_PASSPHRASE}
              >
                <span className="tile-icon">
                  <LockIcon size={16} />
                </span>
                <span className="tile-body">
                  <span className="tile-title">Passphrase</span>
                  <span className="tile-desc">
                    Key derived from your passphrase with PBKDF2 (600k rounds). The link alone stays useless.
                  </span>
                </span>
              </button>

              <button
                type="button"
                className={`tile ${mode === MODE_NONE ? 'is-on' : ''}`}
                onClick={() => setMode(MODE_NONE)}
                aria-pressed={mode === MODE_NONE}
              >
                <span className="tile-icon">
                  <UnlockIcon size={16} />
                </span>
                <span className="tile-body">
                  <span className="tile-title">Open capsule</span>
                  <span className="tile-desc">No encryption. Anyone holding the link can read the files.</span>
                </span>
              </button>
            </div>

            {mode === MODE_PASSPHRASE && (
              <div className="pass-wrap">
                <div className="input-wrap">
                  <input
                    className="input input-has-btn"
                    type={showPass ? 'text' : 'password'}
                    placeholder="At least 8 characters"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    autoComplete="new-password"
                    aria-label="Passphrase"
                  />
                  <button
                    className="input-btn"
                    type="button"
                    onClick={() => setShowPass((s) => !s)}
                    aria-label={showPass ? 'Hide passphrase' : 'Show passphrase'}
                  >
                    {showPass ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                  </button>
                </div>
                <p className="hint">Send the passphrase over a different channel than the link. It is never stored.</p>
              </div>
            )}
          </div>

          <div className="bill-card">
            <div className="bill-head">
              <span>Billing preview</span>
              <span className="bill-chip">10 MiB min / object</span>
            </div>
            <div className="bar-line">
              <span className="bar-label">Loose files</span>
              <div className="bar-track">
                <div className="bar-fill is-loose" style={{ width: `${items.length ? looseW : 0}%` }} />
              </div>
              <b>{items.length ? formatPercent(bill.shareLoose) : '—'}</b>
            </div>
            <div className="bar-line">
              <span className="bar-label">One capsule</span>
              <div className="bar-track">
                <div className="bar-fill is-capsule" style={{ width: `${items.length ? capsW : 0}%` }} />
              </div>
              <b>{items.length ? formatPercent(bill.shareCapsule) : '—'}</b>
            </div>
            <div className="bill-rows">
              <div className="bill-row">
                <span>
                  {bill.count} file{bill.count === 1 ? '' : 's'} · {formatBytes(bill.rawBytes)}
                </span>
                <b>{items.length ? formatBilled(bill.looseBilled) : '—'}</b>
              </div>
              <div className="bill-row">
                <span>Capsule ≈ {items.length ? formatBytes(estCapsuleSize) : '—'} · 1 object</span>
                <b>{items.length ? formatBilled(bill.capsuleBilled) : '—'}</b>
              </div>
            </div>

            {items.length > 0 &&
              (saving ? (
                <div className="savings">
                  <strong>Save {formatBilled(bill.saved)} of free tier</strong>
                  <span>
                    {formatPercent(bill.shareLoose)} → {formatPercent(bill.shareCapsule)} of the 10 GiB monthly plan.{' '}
                    {bill.count > 1 ? `${bill.count} objects collapse into one.` : 'One object is easier to share, too.'}
                  </span>
                </div>
              ) : bill.saved === 0 ? (
                <div className="savings is-neutral">
                  <strong>Same 10 MiB floor</strong>
                  <span>
                    This batch already bills at the 10 MiB minimum, so packing costs nothing extra. Sealing and sharing
                    still apply.
                  </span>
                </div>
              ) : (
                <div className="savings is-overhead">
                  <strong>+{formatBilled(-bill.saved)} overhead</strong>
                  <span>
                    The capsule crosses into the next 10 MiB billing step. It still collapses {bill.count} object
                    {bill.count === 1 ? '' : 's'} into one link.
                  </span>
                </div>
              ))}

            {items.length === 0 && (
              <p className="bill-empty">Add files to see how much free-tier quota a capsule saves you.</p>
            )}
          </div>

          <button
            className="btn btn-primary btn-lg btn-block"
            type="button"
            disabled={items.length === 0}
            onClick={handleBuild}
          >
            <LockIcon size={17} />
            Seal &amp; upload
          </button>
          <p className="plan-foot">Capsule bytes are assembled in this tab. Only the finished object is sent to Shelby.</p>
        </aside>
      </div>
    </div>
  );
}
