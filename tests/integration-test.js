const { httpRequestJson } = require('../shared/http-utils');

const GATEWAY = process.env.GATEWAY_URL || 'http://127.0.0.1:3000';

async function runTests() {
  console.log('======================================================================');
  console.log(' INTEGRATION TEST — 8 SKENARIO API GATEWAY & 3 MICROSERVICES (MKU321419)');
  console.log('======================================================================\n');

  // Persiapan: Minta token JWT valid dan token JWT kedaluwarsa dari API Gateway
  const validTokenResp = await httpRequestJson(`${GATEWAY}/auth/token`, {
    method: 'POST',
    body: { user_id: 'USR-001', name: 'Ahmad Fauzi', role: 'customer', expired: false }
  });
  const expiredTokenResp = await httpRequestJson(`${GATEWAY}/auth/token`, {
    method: 'POST',
    body: { user_id: 'USR-001', name: 'Ahmad Fauzi', role: 'customer', expired: true }
  });

  const validJwt = validTokenResp.body.access_token;
  const expiredJwt = expiredTokenResp.body.access_token;

  let createdProdukId = 'PRD-001';
  let createdPesananId = 'ORD-001';
  let createdPembayaranId = 'PAY-001';

  const results = [];

  async function runScenario(no, name, services, expectedStatus, fn) {
    const resp = await fn();
    const pass = resp.statusCode === expectedStatus;
    results.push({
      no,
      name,
      services,
      expectedStatus,
      actualStatus: resp.statusCode,
      traceId: resp.headers['x-trace-id'] || '-',
      pass
    });
    const mark = pass ? 'PASS' : 'FAIL';
    console.log(`[${mark}] Skenario ${no}: ${name}`);
    console.log(`       Service  : ${services}`);
    console.log(`       Expected : ${expectedStatus} | Actual: ${resp.statusCode} | Trace-ID: ${resp.headers['x-trace-id'] || '-'}`);
    if (!pass) {
      console.log(`       Response : ${JSON.stringify(resp.body)}`);
    }
    console.log('');
    return resp;
  }

  // Skenario 1: GET /produk melalui gateway -> 200 OK
  await runScenario(1, 'GET /produk melalui gateway', 'Katalog Produk', 200, () =>
    httpRequestJson(`${GATEWAY}/produk`, { method: 'GET' })
  );

  // Skenario 2: POST /produk dengan data valid -> 201 Created
  const s2 = await runScenario(2, 'POST /produk dengan data valid', 'Katalog Produk', 201, () =>
    httpRequestJson(`${GATEWAY}/produk`, {
      method: 'POST',
      body: {
        sku: 'MON-004',
        nama: 'Monitor IPS 24 Inch',
        kategori: 'Elektronik',
        harga: 2100000,
        stok: 25,
        deskripsi: 'Monitor Full HD 100Hz untuk produktivitas'
      }
    })
  );
  if (s2.body && s2.body.data && s2.body.data.id) {
    createdProdukId = s2.body.data.id;
  }

  // Skenario 3: GET /produk/{id} dengan id tidak ada -> 404 Not Found
  await runScenario(3, 'GET /produk/{id} dengan id tidak ada', 'Katalog Produk', 404, () =>
    httpRequestJson(`${GATEWAY}/produk/PRD-999`, { method: 'GET' })
  );

  // Skenario 4: POST /pesanan dengan token JWT valid -> 201 Created (Pesanan + Katalog Produk)
  const s4 = await runScenario(4, 'POST /pesanan dengan token JWT valid', 'Pesanan dan Katalog Produk', 201, () =>
    httpRequestJson(`${GATEWAY}/pesanan`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${validJwt}` },
      body: {
        produk_id: createdProdukId,
        jumlah: 2,
        nama_pelanggan: 'Ahmad Fauzi'
      }
    })
  );
  if (s4.body && s4.body.data && s4.body.data.id) {
    createdPesananId = s4.body.data.id;
  }

  // Skenario 5: GET /pesanan/{id} dengan id tidak ada -> 404 Not Found
  await runScenario(5, 'GET /pesanan/{id} dengan id tidak ada', 'Pesanan', 404, () =>
    httpRequestJson(`${GATEWAY}/pesanan/ORD-999`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${validJwt}` }
    })
  );

  // Skenario 6: POST /pembayaran dengan token JWT valid -> 201 Created (Pembayaran + Pesanan)
  const s6 = await runScenario(6, 'POST /pembayaran dengan token JWT valid', 'Pembayaran dan Pesanan', 201, () =>
    httpRequestJson(`${GATEWAY}/pembayaran`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${validJwt}` },
      body: {
        pesanan_id: createdPesananId,
        metode_pembayaran: 'QRIS'
      }
    })
  );
  if (s6.body && s6.body.data && s6.body.data.id) {
    createdPembayaranId = s6.body.data.id;
  }

  // Skenario 7: PUT /pembayaran/{id}/status dengan token JWT kedaluwarsa -> 401 Unauthorized
  await runScenario(7, 'PUT /pembayaran/{id}/status dengan token JWT kedaluwarsa', 'Pembayaran', 401, () =>
    httpRequestJson(`${GATEWAY}/pembayaran/${createdPembayaranId}/status`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${expiredJwt}` },
      body: { status: 'PAID' }
    })
  );

  // Skenario 8: GET /pesanan/{id} tanpa token JWT -> 401 Unauthorized
  await runScenario(8, 'GET /pesanan/{id} tanpa token JWT', 'Pesanan', 401, () =>
    httpRequestJson(`${GATEWAY}/pesanan/${createdPesananId}`, { method: 'GET' })
  );

  // Tunggu sebentar agar span async selesai dilaporkan ke Gateway
  await new Promise((r) => setTimeout(r, 300));

  // Ringkasan 5 Metrik Observability & 1 Trace Antar-Service
  const metricsResp = await httpRequestJson(`${GATEWAY}/observability/metrics`, { method: 'GET' });
  const tracesResp = await httpRequestJson(`${GATEWAY}/observability/traces`, { method: 'GET' });

  const passed = results.filter((r) => r.pass).length;
  console.log('======================================================================');
  console.log(` RINGKASAN HASIL: ${passed}/${results.length} SKENARIO LULUS`);
  console.log('======================================================================');
  console.log('\n5 Metrik Observability (Agregat):');
  console.log(JSON.stringify(metricsResp.body.five_metrics_summary, null, 2));

  const multiServiceTrace = (tracesResp.body.traces || []).find((t) => t.services.length >= 3);
  if (multiServiceTrace) {
    console.log('\nContoh Distributed Trace Antar-Service:');
    console.log(JSON.stringify(multiServiceTrace, null, 2));
  }

  if (passed !== results.length) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Integration test gagal dijalankan:', err);
  process.exit(1);
});
