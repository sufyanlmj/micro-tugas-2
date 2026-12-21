const crypto = require('crypto');
const http = require('http');

const GATEWAY_TRACE_URL = process.env.GATEWAY_TRACE_URL || 'http://127.0.0.1:3000/internal/spans';

/**
 * Creates an Observability recorder for a service with:
 * 5 Core Metrics (Prometheus exposition format + JSON summary):
 *   1. http_requests_total        (Counter)   - Total HTTP requests per method, route, status
 *   2. http_request_duration_ms   (Histogram) - Request latency distribution & average (ms)
 *   3. http_errors_total          (Counter)   - Total 4xx/5xx error responses
 *   4. jwt_auth_failures_total    (Counter)   - Total JWT authentication rejections by reason
 *   5. inter_service_calls_total  (Counter)   - Total outbound calls to downstream microservices
 *
 * Plus Distributed Tracing (W3C traceparent / X-Trace-Id + Span reporting to Gateway collector)
 */
function createObservability(serviceName) {
  const httpRequestsTotal = new Map();       // key: method|route|status -> count
  const httpErrorsTotal = new Map();         // key: method|route|status -> count
  const jwtAuthFailuresTotal = new Map();    // key: reason -> count
  const interServiceCallsTotal = new Map();  // key: target|status -> count
  const durationStats = {
    count: 0,
    sumMs: 0,
    minMs: Infinity,
    maxMs: 0,
    buckets: { 10: 0, 50: 0, 100: 0, 250: 0, 500: 0, 1000: 0, '+Inf': 0 }
  };

  function normalizeRoute(rawPath) {
    const clean = (rawPath || '/').split('?')[0];
    return clean
      .replace(/\/[A-Z]{3}-\d+/g, '/{id}')
      .replace(/\/\d+/g, '/{id}')
      .replace(/\/[0-9a-f]{8,}/gi, '/{id}');
  }

  function incMap(map, key) {
    map.set(key, (map.get(key) || 0) + 1);
  }

  function recordHttpRequest(method, path, statusCode, durationMs) {
    const route = normalizeRoute(path);
    incMap(httpRequestsTotal, `${method}|${route}|${statusCode}`);

    if (statusCode >= 400) {
      incMap(httpErrorsTotal, `${method}|${route}|${statusCode}`);
    }

    durationStats.count += 1;
    durationStats.sumMs += durationMs;
    if (durationMs < durationStats.minMs) durationStats.minMs = durationMs;
    if (durationMs > durationStats.maxMs) durationStats.maxMs = durationMs;

    for (const bound of [10, 50, 100, 250, 500, 1000]) {
      if (durationMs <= bound) durationStats.buckets[bound] += 1;
    }
    durationStats.buckets['+Inf'] += 1;
  }

  function recordJwtFailure(reason) {
    incMap(jwtAuthFailuresTotal, reason || 'unknown');
  }

  function recordInterServiceCall(targetService, statusCode) {
    incMap(interServiceCallsTotal, `${targetService}|${statusCode}`);
  }

  function generateId(bytes = 8) {
    return crypto.randomBytes(bytes).toString('hex');
  }

  function extractTraceContext(req) {
    const incomingTraceId = req.headers['x-trace-id'] || generateId(16);
    const parentSpanId = req.headers['x-span-id'] || null;
    const spanId = generateId(8);
    return {
      traceId: incomingTraceId,
      parentSpanId,
      spanId
    };
  }

  function reportSpan(span) {
    if (serviceName === 'api-gateway') return; // gateway stores locally
    try {
      const payload = JSON.stringify(span);
      const url = new URL(GATEWAY_TRACE_URL);
      const req = http.request({
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 1500
      });
      req.on('error', () => {});
      req.write(payload);
      req.end();
    } catch (_) {
      // ignore trace reporter network failures
    }
  }

  function toPrometheusText() {
    const lines = [];

    lines.push('# HELP http_requests_total Total HTTP requests processed by the service');
    lines.push('# TYPE http_requests_total counter');
    for (const [key, val] of httpRequestsTotal.entries()) {
      const [method, route, status] = key.split('|');
      lines.push(`http_requests_total{service="${serviceName}",method="${method}",route="${route}",status="${status}"} ${val}`);
    }

    lines.push('# HELP http_request_duration_ms HTTP request duration in milliseconds');
    lines.push('# TYPE http_request_duration_ms histogram');
    for (const bound of [10, 50, 100, 250, 500, 1000, '+Inf']) {
      lines.push(`http_request_duration_ms_bucket{service="${serviceName}",le="${bound}"} ${durationStats.buckets[bound]}`);
    }
    lines.push(`http_request_duration_ms_sum{service="${serviceName}"} ${durationStats.sumMs.toFixed(2)}`);
    lines.push(`http_request_duration_ms_count{service="${serviceName}"} ${durationStats.count}`);

    lines.push('# HELP http_errors_total Total HTTP 4xx and 5xx error responses');
    lines.push('# TYPE http_errors_total counter');
    for (const [key, val] of httpErrorsTotal.entries()) {
      const [method, route, status] = key.split('|');
      lines.push(`http_errors_total{service="${serviceName}",method="${method}",route="${route}",status="${status}"} ${val}`);
    }

    lines.push('# HELP jwt_auth_failures_total Total JWT authentication rejections');
    lines.push('# TYPE jwt_auth_failures_total counter');
    for (const [reason, val] of jwtAuthFailuresTotal.entries()) {
      lines.push(`jwt_auth_failures_total{service="${serviceName}",reason="${reason}"} ${val}`);
    }

    lines.push('# HELP inter_service_calls_total Total outbound inter-service HTTP calls');
    lines.push('# TYPE inter_service_calls_total counter');
    for (const [key, val] of interServiceCallsTotal.entries()) {
      const [target, status] = key.split('|');
      lines.push(`inter_service_calls_total{service="${serviceName}",target="${target}",status="${status}"} ${val}`);
    }

    return lines.join('\n') + '\n';
  }

  function toJsonSummary() {
    const sumMap = (m) => Array.from(m.values()).reduce((a, b) => a + b, 0);
    return {
      service: serviceName,
      metrics: {
        http_requests_total: sumMap(httpRequestsTotal),
        http_request_duration_avg_ms: durationStats.count > 0 ? Number((durationStats.sumMs / durationStats.count).toFixed(2)) : 0,
        http_request_duration_max_ms: Number(durationStats.maxMs.toFixed(2)),
        http_errors_total: sumMap(httpErrorsTotal),
        jwt_auth_failures_total: sumMap(jwtAuthFailuresTotal),
        inter_service_calls_total: sumMap(interServiceCallsTotal)
      },
      breakdown: {
        requests: Object.fromEntries(httpRequestsTotal),
        errors: Object.fromEntries(httpErrorsTotal),
        jwt_failures: Object.fromEntries(jwtAuthFailuresTotal),
        inter_service_calls: Object.fromEntries(interServiceCallsTotal)
      }
    };
  }

  return {
    serviceName,
    recordHttpRequest,
    recordJwtFailure,
    recordInterServiceCall,
    extractTraceContext,
    reportSpan,
    toPrometheusText,
    toJsonSummary
  };
}

module.exports = { createObservability };
