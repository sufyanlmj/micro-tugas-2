const http = require('http');
const { verifyJwt, extractBearerToken } = require('../../shared/jwt');
const { createObservability } = require('../../shared/observability');
const { readJsonBody, sendJson, httpRequestJson } = require('../../shared/http-utils');

const PORT = Number(process.env.PORT || 3003);
const PESANAN_SERVICE_URL = process.env.PESANAN_SERVICE_URL || 'http://127.0.0.1:3002';
const obs = createObservability('pembayaran-service');

// In-memory store (Entitas eksklusif milik Service Pembayaran)
let seq = 1;
const pembayaranStore = new Map([
  ['PAY-001', {
    id: 'PAY-001',
    pesanan_id: 'ORD-001',
    user_id: 'USR-001',
    metode_pembayaran: 'VIRTUAL_ACCOUNT',
    jumlah_bayar: 8500000,
    status: 'PENDING',
    referensi_transaksi: 'TRX-20261210-001',
    paid_at: null,
    created_at: '2026-12-10T09:05:00.000Z',
    updated_at: '2026-12-10T09:05:00.000Z'
  }]
]);

const VALID_METHODS = ['VIRTUAL_ACCOUNT', 'QRIS', 'TRANSFER_BANK', 'E_WALLET'];
const VALID_STATUS = ['PENDING', 'PAID', 'FAILED', 'REFUNDED'];

const server = http.createServer(async (req, res) => {
  const startTime = Date.now();
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();
  const traceCtx = obs.extractTraceContext(req);

  let routeLabel = pathname;

  const finish = (statusCode, payload) => {
    const durationMs = Date.now() - startTime;
    if (!pathname.startsWith('/metrics') && pathname !== '/health') {
      obs.recordHttpRequest(method, routeLabel, statusCode, durationMs);
      obs.reportSpan({
        traceId: traceCtx.traceId,
        spanId: traceCtx.spanId,
        parentSpanId: traceCtx.parentSpanId,
        service: 'pembayaran-service',
        operation: `${method} ${routeLabel}`,
        statusCode,
        startTime,
        durationMs
      });
    }
    sendJson(res, statusCode, payload, traceCtx);
  };

  try {
    // Health & Observability endpoints
    if (method === 'GET' && pathname === '/health') {
      return finish(200, { service: 'pembayaran-service', status: 'UP', total_pembayaran: pembayaranStore.size });
    }
    if (method === 'GET' && pathname === '/metrics') {
      const text = obs.toPrometheusText();
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      return res.end(text);
    }
    if (method === 'GET' && pathname === '/metrics/json') {
      return finish(200, obs.toJsonSummary());
    }

    if (pathname === '/pembayaran') routeLabel = '/pembayaran';
    else if (/^\/pembayaran\/[^/]+\/status$/.test(pathname)) routeLabel = '/pembayaran/{id}/status';
    else if (/^\/pembayaran\/[^/]+$/.test(pathname)) routeLabel = '/pembayaran/{id}';

    // Middleware Autentikasi JWT (verifikasi signature HMAC-SHA256 & klaim exp)
    const token = extractBearerToken(req);
    const jwtCheck = verifyJwt(token);
    if (!jwtCheck.valid) {
      obs.recordJwtFailure(jwtCheck.reason);
      return finish(401, {
        status: 'error',
        error: 'UNAUTHORIZED',
        reason: jwtCheck.reason,
        message: jwtCheck.message
      });
    }
    const authUser = jwtCheck.payload;

    // 1. GET /pembayaran - Daftar semua transaksi pembayaran
    if (method === 'GET' && pathname === '/pembayaran') {
      const items = Array.from(pembayaranStore.values());
      return finish(200, {
        status: 'success',
        service: 'pembayaran-service',
        total: items.length,
        data: items
      });
    }

    // 2. POST /pembayaran - Buat transaksi pembayaran baru (validasi ke Pesanan Service)
    if (method === 'POST' && pathname === '/pembayaran') {
      const body = await readJsonBody(req);
      if (!body.pesanan_id || !body.metode_pembayaran || !VALID_METHODS.includes(body.metode_pembayaran)) {
        return finish(400, {
          status: 'error',
          error: 'VALIDATION_ERROR',
          message: `Field "pesanan_id" dan "metode_pembayaran" (${VALID_METHODS.join(', ')}) wajib diisi.`
        });
      }

      // Panggilan antar-service ke Service Pesanan dengan meneruskan JWT & Trace ID
      const pesananResp = await httpRequestJson(
        `${PESANAN_SERVICE_URL}/pesanan/${encodeURIComponent(body.pesanan_id)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            'X-Trace-Id': traceCtx.traceId,
            'X-Span-Id': traceCtx.spanId
          }
        }
      );
      obs.recordInterServiceCall('pesanan-service', pesananResp.statusCode);

      if (pesananResp.statusCode === 404) {
        return finish(404, {
          status: 'error',
          error: 'ORDER_NOT_FOUND',
          message: `Pesanan '${body.pesanan_id}' tidak ditemukan di Service Pesanan.`
        });
      }
      if (pesananResp.statusCode !== 200 || !pesananResp.body || !pesananResp.body.data) {
        return finish(502, {
          status: 'error',
          error: 'UPSTREAM_ERROR',
          message: 'Gagal memvalidasi pesanan dari Service Pesanan.'
        });
      }

      const pesanan = pesananResp.body.data;
      const jumlahBayar = body.jumlah_bayar !== undefined ? body.jumlah_bayar : pesanan.total_harga;
      if (typeof jumlahBayar !== 'number' || jumlahBayar !== pesanan.total_harga) {
        return finish(400, {
          status: 'error',
          error: 'AMOUNT_MISMATCH',
          message: `Jumlah bayar (${jumlahBayar}) tidak sesuai dengan total tagihan pesanan (${pesanan.total_harga}).`
        });
      }

      seq += 1;
      const id = `PAY-${String(seq).padStart(3, '0')}`;
      const now = new Date().toISOString();
      const newPembayaran = {
        id,
        pesanan_id: pesanan.id,
        user_id: authUser.sub || 'USR-001',
        metode_pembayaran: body.metode_pembayaran,
        jumlah_bayar: jumlahBayar,
        status: 'PENDING',
        referensi_transaksi: `TRX-${Date.now()}-${String(seq).padStart(3, '0')}`,
        paid_at: null,
        created_at: now,
        updated_at: now
      };
      pembayaranStore.set(id, newPembayaran);

      return finish(201, {
        status: 'success',
        service: 'pembayaran-service',
        message: 'Transaksi pembayaran berhasil dibuat.',
        data: newPembayaran
      });
    }

    // 4. PUT /pembayaran/{id}/status - Perbarui status pembayaran
    const matchStatus = pathname.match(/^\/pembayaran\/([^/]+)\/status$/);
    if (matchStatus && method === 'PUT') {
      const id = decodeURIComponent(matchStatus[1]);
      const existing = pembayaranStore.get(id);
      if (!existing) {
        return finish(404, {
          status: 'error',
          error: 'PAYMENT_NOT_FOUND',
          message: `Pembayaran dengan ID '${id}' tidak ditemukan.`
        });
      }
      const body = await readJsonBody(req);
      if (!body.status || !VALID_STATUS.includes(body.status)) {
        return finish(400, {
          status: 'error',
          error: 'VALIDATION_ERROR',
          message: `Status tidak valid. Pilihan: ${VALID_STATUS.join(', ')}.`
        });
      }

      existing.status = body.status;
      existing.updated_at = new Date().toISOString();
      if (body.status === 'PAID') {
        existing.paid_at = existing.updated_at;
        // Sinkronisasi status pesanan menjadi PAID
        const syncResp = await httpRequestJson(
          `${PESANAN_SERVICE_URL}/pesanan/${encodeURIComponent(existing.pesanan_id)}/status`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${token}`,
              'X-Trace-Id': traceCtx.traceId,
              'X-Span-Id': traceCtx.spanId
            },
            body: { status: 'PAID' }
          }
        );
        obs.recordInterServiceCall('pesanan-service', syncResp.statusCode);
      }
      pembayaranStore.set(id, existing);

      return finish(200, {
        status: 'success',
        service: 'pembayaran-service',
        message: `Status pembayaran '${id}' berhasil diperbarui menjadi '${existing.status}'.`,
        data: existing
      });
    }

    // Route pattern: /pembayaran/:id
    const matchById = pathname.match(/^\/pembayaran\/([^/]+)$/);
    if (matchById) {
      const id = decodeURIComponent(matchById[1]);

      // 3. GET /pembayaran/{id} - Detail pembayaran
      if (method === 'GET') {
        const pembayaran = pembayaranStore.get(id);
        if (!pembayaran) {
          return finish(404, {
            status: 'error',
            error: 'PAYMENT_NOT_FOUND',
            message: `Pembayaran dengan ID '${id}' tidak ditemukan.`
          });
        }
        return finish(200, {
          status: 'success',
          service: 'pembayaran-service',
          data: pembayaran
        });
      }

      // 5. DELETE /pembayaran/{id} - Hapus transaksi pembayaran
      if (method === 'DELETE') {
        const existing = pembayaranStore.get(id);
        if (!existing) {
          return finish(404, {
            status: 'error',
            error: 'PAYMENT_NOT_FOUND',
            message: `Pembayaran dengan ID '${id}' tidak ditemukan.`
          });
        }
        pembayaranStore.delete(id);
        return finish(200, {
          status: 'success',
          service: 'pembayaran-service',
          message: `Pembayaran '${id}' berhasil dihapus.`,
          data: existing
        });
      }
    }

    return finish(404, {
      status: 'error',
      error: 'ENDPOINT_NOT_FOUND',
      message: `Endpoint ${method} ${pathname} tidak ditemukan di Pembayaran Service.`
    });
  } catch (err) {
    return finish(err.message === 'Invalid JSON payload' ? 400 : 500, {
      status: 'error',
      error: err.message === 'Invalid JSON payload' ? 'INVALID_JSON' : 'INTERNAL_SERVER_ERROR',
      message: err.message
    });
  }
});

server.listen(PORT, () => {
  console.log(`[pembayaran-service] Berjalan di http://127.0.0.1:${PORT}`);
});
