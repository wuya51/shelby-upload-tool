// Thin browser wrapper around the Shelby S3 Gateway (SigV4, path-style, no server).
import { CAPSULE_CONTENT_TYPE } from './capsule.js';

export const DEFAULT_CONNECTION = {
  endpoint: 'https://s3.beta.shelby.xyz',
  region: 'default',
  bucket: '',
  accessKeyId: '',
  secretAccessKey: '',
};

const MULTIPART_THRESHOLD = 20 * 1024 * 1024; // bytes: above this use multipart
const PART_SIZE = 10 * 1024 * 1024; // bytes: min 10 MiB keeps billing efficient
const MIB = 1024 * 1024;

class LinkError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LinkError';
    this.code = code;
  }
}

let sdkPromise;
async function sdk() {
  if (!sdkPromise) {
    sdkPromise = Promise.all([
      import('@aws-sdk/client-s3'),
      import('@aws-sdk/s3-request-presigner'),
    ]).then(([s3, presigner]) => ({ ...s3, getSignedUrl: presigner.getSignedUrl }));
  }
  return sdkPromise;
}

export function normalizeConnection(input = {}) {
  return {
    endpoint: String(input.endpoint || '').trim().replace(/\/+$/, '') || DEFAULT_CONNECTION.endpoint,
    region: String(input.region || '').trim() || DEFAULT_CONNECTION.region,
    bucket: String(input.bucket || '').trim(),
    accessKeyId: String(input.accessKeyId || '').trim(),
    secretAccessKey: String(input.secretAccessKey || '').trim(),
  };
}

export function validateConnection(conn) {
  if (!conn.bucket) return 'Bucket name is required.';
  if (!conn.accessKeyId) return 'Access Key ID is required.';
  if (!conn.secretAccessKey) return 'Secret Access Key is required.';
  if (!/^https?:\/\//i.test(conn.endpoint)) return 'Endpoint must start with https://';
  return null;
}

async function makeClient(conn) {
  const s = await sdk();
  const client = new s.S3Client({
    region: conn.region || 'default',
    endpoint: conn.endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: conn.accessKeyId, secretAccessKey: conn.secretAccessKey },
    // The gateway rejects flexible-checksum aws-chunked bodies; only send/validate when required.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  return { client, s };
}

export async function testConnection(conn) {
  const { client, s } = await makeClient(conn);
  await client.send(new s.ListObjectsV2Command({ Bucket: conn.bucket, MaxKeys: 1 }));
}

export async function listAllObjects(conn) {
  const { client, s } = await makeClient(conn);
  const out = [];
  let token;
  do {
    const res = await client.send(
      new s.ListObjectsV2Command({ Bucket: conn.bucket, MaxKeys: 1000, ContinuationToken: token }),
    );
    for (const item of res.Contents || []) {
      out.push({
        key: item.Key,
        size: item.Size || 0,
        lastModified: item.LastModified ? new Date(item.LastModified).toISOString() : null,
        etag: String(item.ETag || '').replace(/"/g, ''),
        storageClass: item.StorageClass || 'STANDARD',
      });
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return out;
}

export async function presignGetUrl(conn, key, expiresIn = 3600) {
  const { client, s } = await makeClient(conn);
  return s.getSignedUrl(client, new s.GetObjectCommand({ Bucket: conn.bucket, Key: key }), {
    expiresIn,
  });
}

export async function deleteObject(conn, key) {
  const { client, s } = await makeClient(conn);
  await client.send(new s.DeleteObjectCommand({ Bucket: conn.bucket, Key: key }));
}

export async function uploadCapsule(conn, key, blob, onProgress) {
  const { client, s } = await makeClient(conn);
  const Bucket = conn.bucket;
  const Metadata = { 'shelby-capsule': 'v1' };
  const report = (loaded, extra) => onProgress && onProgress({ phase: 'uploading', loaded, total: blob.size, ...extra });

  if (blob.size <= MULTIPART_THRESHOLD) {
    report(0, { indeterminate: true });
    await client.send(
      new s.PutObjectCommand({ Bucket, Key: key, Body: blob, ContentType: CAPSULE_CONTENT_TYPE, Metadata }),
    );
    report(blob.size);
    return { multipart: false, parts: 1 };
  }

  // Multipart: keep every part >= 10 MiB and <= 10000 parts.
  const partSize = Math.max(PART_SIZE, Math.ceil(blob.size / 10000 / MIB) * MIB);
  let uploadId;
  try {
    const created = await client.send(
      new s.CreateMultipartUploadCommand({ Bucket, Key: key, ContentType: CAPSULE_CONTENT_TYPE, Metadata }),
    );
    uploadId = created.UploadId;
    const parts = [];
    let partNumber = 1;
    for (let start = 0; start < blob.size; start += partSize, partNumber++) {
      const end = Math.min(start + partSize, blob.size);
      const body = new Uint8Array(await blob.slice(start, end).arrayBuffer());
      const res = await client.send(
        new s.UploadPartCommand({ Bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, Body: body }),
      );
      parts.push({ ETag: res.ETag, PartNumber: partNumber });
      report(end, { parts: parts.length });
    }
    await client.send(
      new s.CompleteMultipartUploadCommand({
        Bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      }),
    );
    return { multipart: true, parts: parts.length };
  } catch (err) {
    if (uploadId) {
      try {
        await client.send(new s.AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: uploadId }));
      } catch {
        /* best-effort abort */
      }
    }
    throw err;
  }
}

/** Fetch a presigned URL (works with no credentials) and return its bytes. */
export async function fetchPresignedBytes(url, onProgress) {
  let res;
  try {
    res = await fetch(url, { cache: 'no-store' });
  } catch {
    throw new LinkError('NETWORK', 'Could not reach Shelby to download this capsule. Check your connection and try again.');
  }
  if (!res.ok) {
    if (res.status === 403 || res.status === 400) {
      throw new LinkError('EXPIRED', 'This share link has expired or is no longer valid. Ask the sender to issue a fresh link.');
    }
    if (res.status === 404) {
      throw new LinkError('MISSING', 'The capsule object was not found. It may have been deleted by its owner.');
    }
    throw new LinkError('HTTP', `Shelby returned an unexpected response (${res.status}).`);
  }
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (onProgress) onProgress(buf.length, total || buf.length);
    return buf;
  }
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    if (onProgress) onProgress(loaded, total || loaded);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export function friendlyS3Error(err) {
  if (!err) return 'Something went wrong.';
  if (err.name === 'CapsuleError' || err.name === 'LinkError') return err.message;
  const name = err.name || '';
  const status = err.$metadata?.httpStatusCode;
  const msg = err.message || '';
  switch (name) {
    case 'InvalidAccessKeyId':
      return 'Access Key ID not recognised. Check the key in the Shelby console.';
    case 'SignatureDoesNotMatch':
      return 'The Secret Access Key does not match this Access Key ID.';
    case 'NoSuchBucket':
      return 'Bucket not found. Each access key only reaches the bucket it was created for.';
    case 'AccessDenied':
      return 'This access key is not allowed to do that on this bucket.';
    case 'AuthorizationHeaderMalformed':
      return 'Endpoint or region rejected. Shelby expects https://s3.beta.shelby.xyz with region "default".';
    case 'NoSuchKey':
    case 'NotFound':
      return 'Object not found in this bucket.';
    case 'NotImplemented':
      return 'The Shelby S3 gateway does not support that operation.';
    default:
      break;
  }
  if (status === 403) {
    return 'Access denied (403). Check that the key belongs to this bucket and that any link has not expired.';
  }
  if (status === 404) return 'Not found (404).';
  if (status >= 500) return `Shelby gateway error (${status}). Try again in a moment.`;
  if (/fetch|network|ECONNREFUSED|ENOTFOUND|ECONNRESET|Load failed/i.test(`${name} ${msg}`)) {
    return 'Could not reach the S3 gateway. Check your internet connection and the endpoint URL.';
  }
  return msg || name || 'Unexpected error.';
}
