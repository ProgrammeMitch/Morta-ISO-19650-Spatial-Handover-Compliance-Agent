import crypto from 'node:crypto';

/**
 * Parses Morta's `Morta-Signature` header:
 *   Morta-Signature: t=1234567890,v1=5ab0811a0d362f7b...
 */
export function parseMortaSignatureHeader(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') {
    return null;
  }

  const parts = headerValue.split(',').map((p) => p.trim());
  let timestamp = null;
  let signature = null;

  for (const part of parts) {
    const [key, ...rest] = part.split('=');
    const val = rest.join('=').trim();
    if (key === 't') timestamp = val;
    if (key === 'v1') signature = val;
  }

  if (!timestamp || !signature) return null;
  return { timestamp, signature };
}

/**
 * Generates an HMAC-SHA256 hex digest using Morta's signed message format: `${timestamp}.${rawBody}`
 */
export function computeMortaSignature(timestamp, rawBody, secret) {
  const payload = `${timestamp}.${rawBody}`;
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

/**
 * Verifies Morta's `Morta-Signature` header using constant-time comparison
 * and optional replay-window checking.
 */
export function verifyMortaSignature({
  headerValue,
  rawBody,
  secret,
  maxAgeSeconds = 300,
  nowEpochSeconds = Math.floor(Date.now() / 1000),
}) {
  if (!secret) {
    return { valid: false, reason: 'Webhook signing secret is not configured.' };
  }

  const parsed = parseMortaSignatureHeader(headerValue);
  if (!parsed) {
    return { valid: false, reason: 'Missing or malformed Morta-Signature header.' };
  }

  const tsNum = Number(parsed.timestamp);
  if (!Number.isFinite(tsNum)) {
    return { valid: false, reason: 'Invalid timestamp in Morta-Signature header.' };
  }

  if (maxAgeSeconds > 0 && Math.abs(nowEpochSeconds - tsNum) > maxAgeSeconds) {
    return { valid: false, reason: 'Webhook signature timestamp outside allowed tolerance window.' };
  }

  const expected = computeMortaSignature(parsed.timestamp, rawBody || '', secret);
  const expectedBuf = Buffer.from(expected, 'hex');
  let providedBuf;
  try {
    providedBuf = Buffer.from(parsed.signature, 'hex');
  } catch {
    return { valid: false, reason: 'Signature is not valid hex.' };
  }

  if (expectedBuf.length !== providedBuf.length) {
    return { valid: false, reason: 'Signature length mismatch.' };
  }

  const isMatch = crypto.timingSafeEqual(expectedBuf, providedBuf);
  if (!isMatch) {
    return { valid: false, reason: 'Signature digest mismatch.' };
  }

  return { valid: true, timestamp: tsNum };
}
