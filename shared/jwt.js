const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'rahasia-jwt-ecommerce-mku321419-2026';

/**
 * Encode object or Buffer to Base64URL (RFC 7515 / RFC 7519)
 */
function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(JSON.stringify(input), 'utf8');
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Decode Base64URL string to UTF-8 string
 */
function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, 'base64').toString('utf8');
}

/**
 * Create a signed HS256 JWT token
 * @param {object} payload - Claims (sub, name, role, etc.)
 * @param {object} options - { expiresInSeconds: number, secret?: string }
 */
function signJwt(payload, options = {}) {
  const secret = options.secret || JWT_SECRET;
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresInSeconds = options.expiresInSeconds !== undefined ? options.expiresInSeconds : 3600;

  const header = { alg: 'HS256', typ: 'JWT' };
  const fullPayload = {
    ...payload,
    iat: nowSec,
    exp: nowSec + expiresInSeconds,
    iss: 'ecommerce-api-gateway'
  };

  const encodedHeader = base64UrlEncode(header);
  const encodedPayload = base64UrlEncode(fullPayload);
  const signingInput = `${encodedHeader}.${encodedPayload}`;

  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest();

  const encodedSignature = base64UrlEncode(signature);
  return `${signingInput}.${encodedSignature}`;
}

/**
 * Verify an HS256 JWT token:
 * 1. Validate 3-segment structure (header.payload.signature)
 * 2. Validate header algorithm === HS256
 * 3. Recompute HMAC-SHA256 signature and compare with timingSafeEqual
 * 4. Validate exp claim against current Unix timestamp
 */
function verifyJwt(token, secret = JWT_SECRET) {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'missing_token', message: 'Token JWT tidak ditemukan.' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, reason: 'malformed_token', message: 'Format token JWT tidak valid (harus terdiri dari 3 bagian).' };
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;

  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlDecode(encodedHeader));
    payload = JSON.parse(base64UrlDecode(encodedPayload));
  } catch (err) {
    return { valid: false, reason: 'malformed_json', message: 'Header atau payload JWT tidak dapat di-decode.' };
  }

  if (header.alg !== 'HS256') {
    return { valid: false, reason: 'unsupported_alg', message: `Algoritma JWT '${header.alg}' tidak didukung (hanya HS256).` };
  }

  // Step 3: Verifikasi tanda tangan digital (HMAC-SHA256) dengan constant-time comparison
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const expectedSigBuf = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest();
  const expectedEncodedSig = base64UrlEncode(expectedSigBuf);

  const actualBuf = Buffer.from(encodedSignature, 'utf8');
  const expectedBuf = Buffer.from(expectedEncodedSig, 'utf8');

  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, reason: 'invalid_signature', message: 'Tanda tangan (signature) JWT tidak valid.' };
  }

  // Step 4: Verifikasi klaim kedaluwarsa (exp)
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number') {
    return { valid: false, reason: 'missing_exp', message: 'Klaim exp tidak ditemukan pada payload JWT.' };
  }

  if (nowSec >= payload.exp) {
    return {
      valid: false,
      reason: 'token_expired',
      message: `Token JWT sudah kedaluwarsa (exp=${payload.exp}, now=${nowSec}).`
    };
  }

  return { valid: true, header, payload };
}

/**
 * Extract Bearer token from Authorization header
 */
function extractBearerToken(req) {
  const authHeader = req.headers['authorization'] || req.headers['Authorization'];
  if (!authHeader || typeof authHeader !== 'string') {
    return null;
  }
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

module.exports = {
  JWT_SECRET,
  signJwt,
  verifyJwt,
  extractBearerToken
};
