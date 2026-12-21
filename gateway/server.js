const http = require('http');
const fs = require('fs');
const path = require('path');
const { signJwt } = require('../shared/jwt');
const { createObservability } = require('../shared/observability');
const { readJsonBody, sendJson, httpRequestJson } = require('../shared/http-utils');

const PORT = Number(process.env.PORT || 3000);
const ROUTES = [
  { prefix: '/produk', name: 'katalog-produk-service', target: process.env.KATALOG_SERVICE_URL || 'http://127.0.0.1:3001' },
  { prefix: '/pesanan', name: 'pesanan-service', target: process.env.PESANAN_SERVICE_URL || 'http://127.0.0.1:3002' },
  { prefix: '/pembayaran', name: 'pembayaran-service', target: process.env.PEMBAYARAN_SERVICE_URL || 'http://127.0.0.1:3003' }
];

const obs = createObservability('api-gateway');

// In-memory distributed trace store (traceId -> array of spans)
const traceStore = new Map();
const MAX_TRACES = 100;

function addSpan(span) {
  if (!span || !span.traceId) return;
  if (!traceStore.has(span.traceId)) {
    if (traceStore.size >= MAX_TRACES) {
      const oldestKey = traceStore.keys().next().value;
      traceStore.delete(oldestKey);
    }
    traceStore.set(span.traceId, []);
  }
  traceStore.get(span.traceId).push(span);
}

function getAllTraces() {
  const traces = [];
  for (const [traceId, spans] of traceStore.entries()) {
    const sorted = [...spans].sort((a, b) => a.startTime - b.startTime);
    const rootStart = sorted[0]?.startTime || 0;
    const totalDurationMs = sorted.reduce((max, s) => Math.max(max, (s.startTime - rootStart) + s.durationMs), 0);
    const services = Array.from(new Set(sorted.map((s) => s.service)));
    traces.push({
      traceId,
      rootOperation: sorted[0]?.operation || 'UNKNOWN',
      services,
      spanCount: sorted.length,
      totalDurationMs,
      timestamp: new Date(rootStart).toISOString(),
      spans: sorted.map((s) => ({
        ...s,
        offsetMs: Math.max(0, s.startTime - rootStart)
      }))
    });
  }
  return traces.reverse();
}

function proxyRequest(req, res, targetBaseUrl, targetName, traceCtx, startTime, routeLabel) {
  return new Promise((resolve) => {
    const targetUrl = new URL(req.url, targetBaseUrl);
    const forwardHeaders = {
      ...req.headers,
      host: targetUrl.host,
      'x-trace-id': traceCtx.traceId,
      'x-span-id': traceCtx.spanId,
      'x-forwarded-by': 'ecommerce-api-gateway'
    };

    const proxyReq = http.request({
      hostname: targetUrl.hostname,
      port: targetUrl.port || 80,
      path: targetUrl.pathname + targetUrl.search,
      method: req.method,
      headers: forwardHeaders,
      timeout: 8000
    }, (proxyRes) => {
      const chunks = [];
      proxyRes.on('data', (c) => chunks.push(c));
      proxyRes.on('end', () => {
        const durationMs = Date.now() - startTime;
        const bodyBuf = Buffer.concat(chunks);
        const statusCode = proxyRes.statusCode || 502;

        obs.recordHttpRequest(req.method.toUpperCase(), routeLabel, statusCode, durationMs);
        obs.recordInterServiceCall(targetName, statusCode);
        if (statusCode === 401) {
          obs.recordJwtFailure('downstream_401');
        }

        addSpan({
          traceId: traceCtx.traceId,
          spanId: traceCtx.spanId,
          parentSpanId: null,
          service: 'api-gateway',
          operation: `${req.method.toUpperCase()} ${routeLabel} -> ${targetName}`,
          statusCode,
          startTime,
          durationMs
        });

        const respHeaders = { ...proxyRes.headers };
        respHeaders['x-trace-id'] = traceCtx.traceId;
        respHeaders['x-gateway-service'] = targetName;
        respHeaders['content-length'] = bodyBuf.length;

        res.writeHead(statusCode, respHeaders);
        res.end(bodyBuf);
        resolve();
      });
    });

    proxyReq.on('error', (err) => {
      const durationMs = Date.now() - startTime;
      obs.recordHttpRequest(req.method.toUpperCase(), routeLabel, 502, durationMs);
      obs.recordInterServiceCall(targetName, 502);
      addSpan({
        traceId: traceCtx.traceId,
        spanId: traceCtx.spanId,
        parentSpanId: null,
        service: 'api-gateway',
        operation: `${req.method.toUpperCase()} ${routeLabel} -> ${targetName} (ERROR)`,
        statusCode: 502,
        startTime,
        durationMs
      });
      sendJson(res, 502, {
        status: 'error',
        error: 'BAD_GATEWAY',
        message: `Service '${targetName}' tidak dapat dijangkau: ${err.message}`
      }, traceCtx);
      resolve();
    });

    req.pipe(proxyReq);
  });
}

const server = http.createServer(async (req, res) => {
  const startTime = Date.now();
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();
  const traceCtx = obs.extractTraceContext(req);

  try {
    // Internal span collector endpoint (dipanggil oleh 3 service)
    if (method === 'POST' && pathname === '/internal/spans') {
      const span = await readJsonBody(req);
      addSpan(span);
      return sendJson(res, 202, { accepted: true });
    }

    // Root -> redirect ke dashboard
    if (method === 'GET' && pathname === '/') {
      res.writeHead(302, { Location: '/dashboard' });
      return res.end();
    }
    if (method === 'GET' && pathname === '/info') {
      return sendJson(res, 200, {
        name: 'E-Commerce API Gateway',
        course: 'MKU321419 - Proyek Rancangan Kontrak REST API dan API Gateway untuk 3 Service',
        routes: ROUTES.map((r) => ({ prefix: r.prefix, service: r.name, target: r.target })),
        endpoints: {
          auth_token: 'POST /auth/token',
          dashboard: 'GET /dashboard',
          prometheus_metrics: 'GET /metrics',
          observability_metrics_json: 'GET /observability/metrics',
          observability_traces_json: 'GET /observability/traces',
          health: 'GET /health'
        }
      }, traceCtx);
    }

    // Health check semua service
    if (method === 'GET' && pathname === '/health') {
      const checks = await Promise.all(ROUTES.map(async (r) => {
        try {
          const resp = await httpRequestJson(`${r.target}/health`, { timeoutMs: 2000 });
          return { service: r.name, status: resp.statusCode === 200 ? 'UP' : 'DEGRADED', details: resp.body };
        } catch (err) {
          return { service: r.name, status: 'DOWN', error: err.message };
        }
      }));
      return sendJson(res, 200, { gateway: 'UP', services: checks }, traceCtx);
    }

    // Auth token generator (untuk mendapatkan JWT valid atau JWT expired saat pengujian)
    if (method === 'POST' && pathname === '/auth/token') {
      const body = await readJsonBody(req);
      const userId = body.user_id || 'USR-001';
      const name = body.name || 'Ahmad Fauzi';
      const role = body.role || 'customer';
      const expiresInSeconds = body.expired ? -60 : (typeof body.expires_in === 'number' ? body.expires_in : 3600);

      const token = signJwt({ sub: userId, name, role }, { expiresInSeconds });
      const durationMs = Date.now() - startTime;
      obs.recordHttpRequest(method, '/auth/token', 200, durationMs);

      return sendJson(res, 200, {
        status: 'success',
        token_type: 'Bearer',
        expires_in: expiresInSeconds,
        expired: expiresInSeconds <= 0,
        access_token: token
      }, traceCtx);
    }

    // Prometheus metrics endpoint
    if (method === 'GET' && pathname === '/metrics') {
      const text = obs.toPrometheusText();
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      return res.end(text);
    }

    // Aggregated Observability Metrics JSON (Gateway + 3 Services)
    if (method === 'GET' && pathname === '/observability/metrics') {
      const serviceSummaries = await Promise.all(ROUTES.map(async (r) => {
        try {
          const resp = await httpRequestJson(`${r.target}/metrics/json`, { timeoutMs: 2000 });
          return resp.body;
        } catch (_) {
          return { service: r.name, error: 'unreachable', metrics: {} };
        }
      }));

      const all = [obs.toJsonSummary(), ...serviceSummaries];
      const totals = {
        http_requests_total: 0,
        http_errors_total: 0,
        jwt_auth_failures_total: 0,
        inter_service_calls_total: 0,
        http_request_duration_avg_ms: obs.toJsonSummary().metrics.http_request_duration_avg_ms
      };

      for (const s of all) {
        if (!s || !s.metrics) continue;
        totals.http_requests_total += s.metrics.http_requests_total || 0;
        totals.http_errors_total += s.metrics.http_errors_total || 0;
        if (s.service !== 'api-gateway') {
          totals.jwt_auth_failures_total += s.metrics.jwt_auth_failures_total || 0;
        }
        totals.inter_service_calls_total += s.metrics.inter_service_calls_total || 0;
      }

      return sendJson(res, 200, {
        timestamp: new Date().toISOString(),
        five_metrics_summary: totals,
        per_service: all
      }, traceCtx);
    }

    // Distributed Traces JSON
    if (method === 'GET' && pathname === '/observability/traces') {
      const traces = getAllTraces();
      return sendJson(res, 200, {
        total_traces: traces.length,
        traces
      }, traceCtx);
    }

    // Live Observability Dashboard HTML
    if (method === 'GET' && pathname === '/dashboard') {
      const htmlPath = path.join(__dirname, 'dashboard.html');
      const html = fs.readFileSync(htmlPath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    // Dynamic Routing ke 3 Microservice
    const matched = ROUTES.find((r) => pathname === r.prefix || pathname.startsWith(`${r.prefix}/`));
    if (matched) {
      let routeLabel = matched.prefix;
      if (/^\/(produk|pesanan|pembayaran)\/[^/]+\/status$/.test(pathname)) {
        routeLabel = `${matched.prefix}/{id}/status`;
      } else if (/^\/(produk|pesanan|pembayaran)\/[^/]+$/.test(pathname)) {
        routeLabel = `${matched.prefix}/{id}`;
      }
      return await proxyRequest(req, res, matched.target, matched.name, traceCtx, startTime, routeLabel);
    }

    const durationMs = Date.now() - startTime;
    obs.recordHttpRequest(method, pathname, 404, durationMs);
    return sendJson(res, 404, {
      status: 'error',
      error: 'ROUTE_NOT_FOUND',
      message: `Route ${method} ${pathname} tidak terdaftar di API Gateway.`
    }, traceCtx);
  } catch (err) {
    return sendJson(res, 500, {
      status: 'error',
      error: 'GATEWAY_ERROR',
      message: err.message
    }, traceCtx);
  }
});

server.listen(PORT, () => {
  console.log(`[api-gateway] Berjalan di http://127.0.0.1:${PORT}`);
  console.log(`[api-gateway] Observability Dashboard: http://127.0.0.1:${PORT}/dashboard`);
});
