const http = require('http');
const { verifyJwt, extractBearerToken } = require('../../shared/jwt');
const { createObservability } = require('../../shared/observability');
const { readJsonBody, sendJson, httpRequestJson } = require('../../shared/http-utils');

const PORT = Number(process.env.PORT || 3002);
const KATALOG_SERVICE_URL = process.env.KATALOG_SERVICE_URL || 'http://127.0.0.1:3001';
const obs = createObservability('pesanan-service');

// In-memory store (Entitas eksklusif milik Service Pesanan)
let seq = 1;
const pesananStore = new Map([
  ['ORD-001', {
    id: 'ORD-001',
    user_id: 'USR-001',
    nama_pelanggan: 'Ahmad Fauzi',
    produk_id: 'PRD-001',
    nama_produk_snapshot: 'Laptop Ultrabook 14 Inch',
    harga_satuan_snapshot: 8500000,
    jumlah: 1,
    total_harga: 8500000,
    status: 'PENDING',
    created_at: '2026-12-10T09:00:00.000Z',
    updated_at: '2026-12-10T09:00:00.000Z'
  }]
]);

const VALID_STATUS = ['PENDING', 'PAID', 'SHIPPED', 'COMPLETED', 'CANCELLED'];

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
        service: 'pesanan-service',
        operation: `${method} ${routeLabel}`,
        statusCode,
        startTime,
        durationMs
      });
    }
    sendJson(res, statusCode, payload, traceCtx);
  };

  try {
    // Health & Observability (tidak memerlukan JWT agar dapat di-scrape Prometheus)
    if (method === 'GET' && pathname === '/health') {
      return finish(200, { service: 'pesanan-service', status: 'UP', total_pesanan: pesananStore.size });
    }
    if (method === 'GET' && pathname === '/metrics') {
      const text = obs.toPrometheusText();
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      return res.end(text);
    }
    if (method === 'GET' && pathname === '/metrics/json') {
      return finish(200, obs.toJsonSummary());
    }

    // Normalisasi route label sebelum cek JWT agar metrik akurat
    if (pathname === '/pesanan') routeLabel = '/pesanan';
    else if (/^\/pesanan\/[^/]+\/status$/.test(pathname)) routeLabel = '/pesanan/{id}/status';
    else if (/^\/pesanan\/[^/]+$/.test(pathname)) routeLabel = '/pesanan/{id}';

    // Middleware Autentikasi JWT (Service Pesanan adalah service terproteksi)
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

    // 1. GET /pesanan - Daftar semua pesanan
    if (method === 'GET' && pathname === '/pesanan') {
      const items = Array.from(pesananStore.values());
      return finish(200, {
        status: 'success',
        service: 'pesanan-service',
        total: items.length,
        data: items
      });
    }

    // 2. POST /pesanan - Buat pesanan baru (memanggil Katalog Produk Service)
    if (method === 'POST' && pathname === '/pesanan') {
      const body = await readJsonBody(req);
      if (!body.produk_id || typeof body.jumlah !== 'number' || !Number.isInteger(body.jumlah) || body.jumlah <= 0) {
        return finish(400, {
          status: 'error',
          error: 'VALIDATION_ERROR',
          message: 'Field "produk_id" (string) dan "jumlah" (bilangan bulat > 0) wajib diisi.'
        });
      }

      // Panggilan antar-service ke Service Katalog Produk dengan propagasi Trace ID
      const produkResp = await httpRequestJson(
        `${KATALOG_SERVICE_URL}/produk/${encodeURIComponent(body.produk_id)}`,
        {
          method: 'GET',
          headers: {
            'X-Trace-Id': traceCtx.traceId,
            'X-Span-Id': traceCtx.spanId
          }
        }
      );
      obs.recordInterServiceCall('katalog-produk-service', produkResp.statusCode);

      if (produkResp.statusCode === 404) {
        return finish(404, {
          status: 'error',
          error: 'PRODUCT_NOT_FOUND',
          message: `Produk '${body.produk_id}' tidak ditemukan di Service Katalog Produk.`
        });
      }
      if (produkResp.statusCode !== 200 || !produkResp.body || !produkResp.body.data) {
        return finish(502, {
          status: 'error',
          error: 'UPSTREAM_ERROR',
          message: 'Gagal mengambil data produk dari Service Katalog Produk.'
        });
      }

      const produk = produkResp.body.data;
      if (produk.stok < body.jumlah) {
        return finish(400, {
          status: 'error',
          error: 'INSUFFICIENT_STOCK',
          message: `Stok produk '${produk.nama}' tidak mencukupi (tersedia: ${produk.stok}, diminta: ${body.jumlah}).`
        });
      }

      seq += 1;
      const id = `ORD-${String(seq).padStart(3, '0')}`;
      const now = new Date().toISOString();
      const newPesanan = {
        id,
        user_id: authUser.sub || 'USR-001',
        nama_pelanggan: body.nama_pelanggan || authUser.name || 'Pelanggan',
        produk_id: produk.id,
        nama_produk_snapshot: produk.nama,
        harga_satuan_snapshot: produk.harga,
        jumlah: body.jumlah,
        total_harga: produk.harga * body.jumlah,
        status: 'PENDING',
        created_at: now,
        updated_at: now
      };
      pesananStore.set(id, newPesanan);

      return finish(201, {
        status: 'success',
        service: 'pesanan-service',
        message: 'Pesanan berhasil dibuat.',
        data: newPesanan
      });
    }

    // 4. PUT /pesanan/{id}/status - Perbarui status pesanan
    const matchStatus = pathname.match(/^\/pesanan\/([^/]+)\/status$/);
    if (matchStatus && method === 'PUT') {
      const id = decodeURIComponent(matchStatus[1]);
      const existing = pesananStore.get(id);
      if (!existing) {
        return finish(404, {
          status: 'error',
          error: 'ORDER_NOT_FOUND',
          message: `Pesanan dengan ID '${id}' tidak ditemukan.`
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
      pesananStore.set(id, existing);

      return finish(200, {
        status: 'success',
        service: 'pesanan-service',
        message: `Status pesanan '${id}' diperbarui menjadi '${existing.status}'.`,
        data: existing
      });
    }

    // Route pattern: /pesanan/:id
    const matchById = pathname.match(/^\/pesanan\/([^/]+)$/);
    if (matchById) {
      const id = decodeURIComponent(matchById[1]);

      // 3. GET /pesanan/{id} - Detail pesanan
      if (method === 'GET') {
        const pesanan = pesananStore.get(id);
        if (!pesanan) {
          return finish(404, {
            status: 'error',
            error: 'ORDER_NOT_FOUND',
            message: `Pesanan dengan ID '${id}' tidak ditemukan.`
          });
        }
        return finish(200, {
          status: 'success',
          service: 'pesanan-service',
          data: pesanan
        });
      }

      // 5. DELETE /pesanan/{id} - Hapus/batalkan pesanan
      if (method === 'DELETE') {
        const existing = pesananStore.get(id);
        if (!existing) {
          return finish(404, {
            status: 'error',
            error: 'ORDER_NOT_FOUND',
            message: `Pesanan dengan ID '${id}' tidak ditemukan.`
          });
        }
        pesananStore.delete(id);
        return finish(200, {
          status: 'success',
          service: 'pesanan-service',
          message: `Pesanan '${id}' berhasil dihapus.`,
          data: existing
        });
      }
    }

    return finish(404, {
      status: 'error',
      error: 'ENDPOINT_NOT_FOUND',
      message: `Endpoint ${method} ${pathname} tidak ditemukan di Pesanan Service.`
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
  console.log(`[pesanan-service] Berjalan di http://127.0.0.1:${PORT}`);
});
