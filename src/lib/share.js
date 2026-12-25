export const EXPIRY_OPTIONS = [
  { label: '1 hour', seconds: 3600 },
  { label: '24 hours', seconds: 86400 },
  { label: '7 days', seconds: 604800 },
];

/**
 * Build the zero-knowledge share URL. Everything after "#" stays in the
 * browser: the signed GET URL (so the recipient needs no credentials) and the
 * capsule key (or a flag asking for a passphrase).
 */
export function buildShareLink({ presignedUrl, keyB64 }) {
  const q = new URLSearchParams();
  q.set('u', presignedUrl);
  if (keyB64) q.set('k', keyB64);
  return `${location.origin}${location.pathname}#/c?${q.toString()}`;
}

/** Parse the query part that follows "#/c" in the hash route. */
export function parseViewerParams(rawQuery) {
  const qs = String(rawQuery || '').replace(/^\?/, '');
  const p = new URLSearchParams(qs);
  return {
    url: p.get('u') || '',
    key: p.get('k') || '',
  };
}
