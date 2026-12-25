import { useState } from 'react';
import { parseCredentials } from '../lib/parseKey.js';
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  GoogleIcon,
  KeyIcon,
  SyncIcon,
} from './Icons.jsx';

const CONSOLE_URL = 'https://console.shelby.xyz';

/**
 * Step-by-step guide for creating a Shelby access key in the official console,
 * plus a paste box that fills the connect form from console text / .env / rclone / JSON.
 */
export default function KeyGuide({ signedInEmail, syncOn, onFill }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [miss, setMiss] = useState('');

  const apply = () => {
    const parsed = parseCredentials(text);
    if (!parsed.accessKeyId && !parsed.secretAccessKey) {
      setMiss('No Shelby key found in that text. Look for an ID starting with SHLB and a secret starting with shelby_.');
      return;
    }
    onFill(parsed);
    if (parsed.accessKeyId && parsed.secretAccessKey) {
      setMiss('');
      setText('');
      setOpen(false);
      return;
    }
    if (parsed.accessKeyId && !parsed.secretAccessKey) {
      setMiss('Got the Access Key ID. The Secret Access Key was not in the paste — add the line that starts with shelby_.');
    } else {
      setMiss('Got the Secret Access Key. The Access Key ID was not in the paste — add the SHLB… value.');
    }
  };

  return (
    <div className={`key-guide ${open ? 'is-open' : ''}`}>
      <button
        type="button"
        className="guide-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="key-guide-panel"
      >
        <span className="guide-toggle-icon">
          <KeyIcon size={16} />
        </span>
        <span className="guide-toggle-copy">
          <strong>New to Shelby? Create an access key</strong>
          <em>Console → bucket → Access keys · the secret is shown once</em>
        </span>
        <ChevronDownIcon size={16} className="guide-caret" />
      </button>

      {open && (
        <div className="guide-panel" id="key-guide-panel">
          <ol className="guide-steps">
            <li>
              <span className="step-n">1</span>
              <div>
                <strong>Open the Shelby console.</strong>{' '}
                <a href={CONSOLE_URL} target="_blank" rel="noreferrer">
                  console.shelby.xyz <ArrowUpRightIcon size={11} />
                </a>
                {signedInEmail ? (
                  <span className="step-note is-in">
                    <GoogleIcon size={12} />
                    You are signed in here as {signedInEmail} — pick the same Google account in the console.
                  </span>
                ) : (
                  <span className="step-note">It signs in with Google; there is no wallet login any more.</span>
                )}
              </div>
            </li>
            <li>
              <span className="step-n">2</span>
              <div>
                <strong>Open your bucket → Access keys → create a key.</strong> Your default project already has a
                bucket, and each key reaches exactly that one bucket.
              </div>
            </li>
            <li>
              <span className="step-n">3</span>
              <div>
                <strong>Copy both values.</strong> The Access Key ID starts with <code>SHLB</code> and the Secret Access
                Key starts with <code>shelby_</code>. The secret is displayed only once — if it is lost, create a fresh
                key and delete the old one.
              </div>
            </li>
            <li>
              <span className="step-n">4</span>
              <div>
                <strong>Paste them below</strong> or type them into the form. Endpoint <code>s3.beta.shelby.xyz</code>,
                region <code>default</code> and path-style addressing are already set for you.
              </div>
            </li>
          </ol>

          <div className="paste-box">
            <label htmlFor="kg-paste">Paste the key pair — both at once</label>
            <textarea
              id="kg-paste"
              className="guide-textarea mono"
              rows={3}
              spellCheck={false}
              placeholder={'Access key ID: SHLB…\nSecret access key: shelby_…'}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (miss) setMiss('');
              }}
            />
            <div className="paste-foot">
              <span className="paste-hint">Reads console notes, .env, rclone, JSON or boto3 snippets.</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={apply} disabled={!text.trim()}>
                Fill the form
              </button>
            </div>
            {miss && (
              <p className="paste-miss" role="alert">
                {miss}
              </p>
            )}
          </div>

          {syncOn ? (
            <p className="guide-sync-note">
              <SyncIcon size={13} />
              <span>
                Drive backup is on: tick <b>Remember on this device</b> below and the new connection is pushed to your
                Google Drive right after it connects.
              </span>
            </p>
          ) : signedInEmail ? (
            <p className="guide-sync-note">
              <SyncIcon size={13} />
              <span>
                Signed in with Google? Turn on <b>Drive backup</b> under Account to carry this key to your other
                devices.
              </span>
            </p>
          ) : null}

          <p className="guide-sync-note is-quiet">
            <span>
              Keys stay in this browser. The console never hands keys to third-party apps — you always copy them across
              yourself.
            </span>
          </p>
        </div>
      )}
    </div>
  );
}
