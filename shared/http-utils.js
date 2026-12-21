const http = require('http');

/**
 * Parse JSON request body safely
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Send JSON HTTP response with trace headers
 */
function sendJson(res, statusCode, data, traceCtx = null) {
  const body = JSON.stringify(data, null, 2);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  };
  if (traceCtx) {
    headers['X-Trace-Id'] = traceCtx.traceId;
    headers['X-Span-Id'] = traceCtx.spanId;
  }
  res.writeHead(statusCode, headers);
  res.end(body);
}

/**
 * Lightweight HTTP client for inter-service calls with trace propagation
 */
function httpRequestJson(urlString, { method = 'GET', headers = {}, body = null, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const payload = body !== null ? JSON.stringify(body) : null;

    const reqHeaders = {
      Accept: 'application/json',
      ...headers
    };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname + url.search,
      method,
      headers: reqHeaders,
      timeout: timeoutMs
    }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch (_) {
          parsed = raw;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: parsed,
          rawBody: raw
        });
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error('Inter-service request timeout'));
    });
    req.on('error', reject);

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

module.exports = {
  readJsonBody,
  sendJson,
  httpRequestJson
};
