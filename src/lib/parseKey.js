// Pulls a Shelby access key pair (and optional bucket) out of pasted console text,
// .env lines, rclone snippets, JSON or boto3 code. Pure so it can be unit-tested.

const KEY_ID_RE = /\bSHLB[A-Za-z0-9]{8,}\b/;
const SECRET_RE = /\bshelby_[A-Za-z0-9_-]{12,}\b/;
const ID_LINE_RE = /(access[ _-]?key[ _-]?id|aws_access_key_id|accessKeyId)\s*["']?\s*[:=]\s*["']?([^"'\s,}]+)/i;
const SECRET_LINE_RE = /(secret[ _-]?access[ _-]?key|aws_secret_access_key|secretAccessKey)\s*["']?\s*[:=]\s*["']?([^"'\s,}]+)/i;
// Leading group keeps the value in match[2], the slot pick() reads.
const BUCKET_LINE_RE = /(^|[\s"'])(?:bucket|bucket_name|s3_bucket)\s*["']?\s*[:=]\s*["']?([^"'\s,}]+)/i;

function valid(value) {
  if (!value) return '';
  if (/^<.*>$/.test(value) || /[<>${}]/.test(value)) return '';
  if (/^(your|example|replace|change)[-_]/i.test(value)) return '';
  return value;
}

function pick(line, re) {
  const m = re.exec(line);
  if (!m) return '';
  return valid(String(m[2] || '').trim().replace(/^[`"']+|[`"',;]+$/g, ''));
}

/**
 * @param {string} text raw paste
 * @returns {{accessKeyId: string, secretAccessKey: string, bucket: string, found: boolean}}
 */
export function parseCredentials(text) {
  const raw = String(text || '');
  let accessKeyId = (KEY_ID_RE.exec(raw) || [''])[0];
  let secretAccessKey = (SECRET_RE.exec(raw) || [''])[0];
  let bucket = '';

  for (const line of raw.split(/\r?\n/)) {
    if (!accessKeyId) accessKeyId = pick(line, ID_LINE_RE);
    if (!secretAccessKey) secretAccessKey = pick(line, SECRET_LINE_RE);
    if (!bucket) {
      const candidate = pick(line, BUCKET_LINE_RE);
      if (candidate && /^[a-z0-9][a-z0-9._-]{1,62}$/i.test(candidate)) bucket = candidate;
    }
    if (accessKeyId && secretAccessKey && bucket) break;
  }

  return {
    accessKeyId,
    secretAccessKey,
    bucket,
    found: !!(accessKeyId || secretAccessKey),
  };
}
