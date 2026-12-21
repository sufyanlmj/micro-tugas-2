const http = require('http');
const { createObservability } = require('../../shared/observability');
const { readJsonBody, sendJson } = require('../../shared/http-utils');

const PORT = Number(process.env.PORT || 3001);
const obs = createObservability('katalog-produk-service');

// In-memory store (Entitas eksklusif milik Service Katalog Produk)
let seq = 3;
const produkStore = new Map([
  ['PRD-001', {
    id: 'PRD-001',
    sku: 'LAP-001',
    nama: 'Laptop Ultrabook 14 Inch',
    kategori: 'Elektronik',
    harga: 8500000,
    stok: 15,
    deskripsi: 'Laptop ringan untuk mahasiswa dan developer',
    created_at: '2026-12-01T08:00:00.000Z',
    updated_at: '2026-12-01T08:00:00.000Z'
  }],
  ['PRD-002', {
    id: 'PRD-002',
    sku: 'KBD-002',
    nama: 'Mechanical Keyboard TKL',
    kategori: 'Aksesoris',
    harga: 650000,
    stok: 40,
    deskripsi: 'Keyboard mekanikal switch tactile',
    created_at: '2026-12-02T09:00:00.000Z',
    updated_at: '2026-12-02T09:00:00.000Z'
  }],
  ['PRD-003', {
    id: 'PRD-003',
    sku: 'MOU-003',
    nama: 'Wireless Ergonomic Mouse',
    kategori: 'Aksesoris',
    harga: 320000,
    stok: 50,
    deskripsi: 'Mouse nirkabel dual-mode Bluetooth & 2.4GHz',
    created_at: '2026-12-03T10:00:00.000Z',
    updated_at: '2026-12-03T10:00:00.000Z'
  }]
]);

function validateProdukPayload(body, isUpdate = false) {
  const errors = [];
  if (!isUpdate || body.nama !== undefined) {
    if (!body.nama || typeof body.nama !== 'string' || body.nama.trim().length < 2) {
      errors.push('Field "nama" wajib diisi minimal 2 karakter.');
    }
  }
  if (!isUpdate || body.kategori !== undefined) {
    if (!body.kategori || typeof body.kategori !== 'string') {
      errors.push('Field "kategori" wajib diisi berupa string.');
    }
  }
  if (!isUpdate || body.harga !== undefined) {
    if (typeof body.harga !== 'number' || body.harga <= 0) {
      errors.push('Field "harga" wajib berupa angka lebih dari 0.');
    }
  }
  if (!isUpdate || body.stok !== undefined) {
    if (typeof body.stok !== 'number' || !Number.isInteger(body.stok) || body.stok < 0) {
      errors.push('Field "stok" wajib berupa bilangan bulat >= 0.');
    }
  }
  return errors;
}

const server = http.createServer(async (req, res) => {
  const startTime = Date.now();
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();
  const traceCtx = obs.extractTraceContext(req);

  let statusCode = 200;
  let routeLabel = pathname;

  const finish = (code, payload) => {
    statusCode = code;
    const durationMs = Date.now() - startTime;
    if (!pathname.startsWith('/metrics') && pathname !== '/health') {
      obs.recordHttpRequest(method, routeLabel, statusCode, durationMs);
      obs.reportSpan({
        traceId: traceCtx.traceId,
        spanId: traceCtx.spanId,
        parentSpanId: traceCtx.parentSpanId,
        service: 'katalog-produk-service',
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
      return finish(200, { service: 'katalog-produk-service', status: 'UP', total_produk: produkStore.size });
    }
    if (method === 'GET' && pathname === '/metrics') {
      const text = obs.toPrometheusText();
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      return res.end(text);
    }
    if (method === 'GET' && pathname === '/metrics/json') {
      return finish(200, obs.toJsonSummary());
    }

    // 1. GET /produk - Daftar semua produk
    if (method === 'GET' && pathname === '/produk') {
      routeLabel = '/produk';
      let items = Array.from(produkStore.values());
      const kategori = url.searchParams.get('kategori');
      if (kategori) {
        items = items.filter((p) => p.kategori.toLowerCase() === kategori.toLowerCase());
      }
      return finish(200, {
        status: 'success',
        service: 'katalog-produk-service',
        total: items.length,
        data: items
      });
    }

    // 2. POST /produk - Tambah produk baru
    if (method === 'POST' && pathname === '/produk') {
      routeLabel = '/produk';
      const body = await readJsonBody(req);
      const errors = validateProdukPayload(body, false);
      if (errors.length > 0) {
        return finish(400, {
          status: 'error',
          error: 'VALIDATION_ERROR',
          message: 'Data produk tidak valid.',
          details: errors
        });
      }

      seq += 1;
      const id = `PRD-${String(seq).padStart(3, '0')}`;
      const now = new Date().toISOString();
      const newProduk = {
        id,
        sku: body.sku || `SKU-${String(seq).padStart(3, '0')}`,
        nama: body.nama.trim(),
        kategori: body.kategori.trim(),
        harga: body.harga,
        stok: body.stok,
        deskripsi: body.deskripsi || '',
        created_at: now,
        updated_at: now
      };
      produkStore.set(id, newProduk);

      return finish(201, {
        status: 'success',
        service: 'katalog-produk-service',
        message: 'Produk berhasil ditambahkan.',
        data: newProduk
      });
    }

    // Route pattern: /produk/:id
    const matchById = pathname.match(/^\/produk\/([^/]+)$/);
    if (matchById) {
      routeLabel = '/produk/{id}';
      const id = decodeURIComponent(matchById[1]);

      // 3. GET /produk/{id} - Detail produk
      if (method === 'GET') {
        const produk = produkStore.get(id);
        if (!produk) {
          return finish(404, {
            status: 'error',
            error: 'PRODUCT_NOT_FOUND',
            message: `Produk dengan ID '${id}' tidak ditemukan.`
          });
        }
        return finish(200, {
          status: 'success',
          service: 'katalog-produk-service',
          data: produk
        });
      }

      // 4. PUT /produk/{id} - Perbarui produk
      if (method === 'PUT') {
        const existing = produkStore.get(id);
        if (!existing) {
          return finish(404, {
            status: 'error',
            error: 'PRODUCT_NOT_FOUND',
            message: `Produk dengan ID '${id}' tidak ditemukan.`
          });
        }
        const body = await readJsonBody(req);
        const errors = validateProdukPayload(body, true);
        if (errors.length > 0) {
          return finish(400, {
            status: 'error',
            error: 'VALIDATION_ERROR',
            message: 'Data pembaruan produk tidak valid.',
            details: errors
          });
        }
        const updated = {
          ...existing,
          sku: body.sku !== undefined ? body.sku : existing.sku,
          nama: body.nama !== undefined ? body.nama.trim() : existing.nama,
          kategori: body.kategori !== undefined ? body.kategori.trim() : existing.kategori,
          harga: body.harga !== undefined ? body.harga : existing.harga,
          stok: body.stok !== undefined ? body.stok : existing.stok,
          deskripsi: body.deskripsi !== undefined ? body.deskripsi : existing.deskripsi,
          updated_at: new Date().toISOString()
        };
        produkStore.set(id, updated);

        return finish(200, {
          status: 'success',
          service: 'katalog-produk-service',
          message: 'Produk berhasil diperbarui.',
          data: updated
        });
      }

      // 5. DELETE /produk/{id} - Hapus produk
      if (method === 'DELETE') {
        const existing = produkStore.get(id);
        if (!existing) {
          return finish(404, {
            status: 'error',
            error: 'PRODUCT_NOT_FOUND',
            message: `Produk dengan ID '${id}' tidak ditemukan.`
          });
        }
        produkStore.delete(id);
        return finish(200, {
          status: 'success',
          service: 'katalog-produk-service',
          message: `Produk '${id}' berhasil dihapus.`,
          data: existing
        });
      }
    }

    return finish(404, {
      status: 'error',
      error: 'ENDPOINT_NOT_FOUND',
      message: `Endpoint ${method} ${pathname} tidak ditemukan di Katalog Produk Service.`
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
  console.log(`[katalog-produk-service] Berjalan di http://127.0.0.1:${PORT}`);
});
