# Proyek Rancangan Kontrak REST API dan API Gateway untuk 3 Service (MKU321419)

Implementasi sistem e-commerce sederhana berbasis arsitektur **Microservices** dengan **3 Service terpisah**, **API Gateway** sebagai satu-satunya pintu masuk klien, autentikasi **JWT (HS256)** pada service terproteksi, spesifikasi **OpenAPI 3.0**, pengujian **8 skenario integration test**, serta **5 metrik observability & distributed tracing**.

## Arsitektur Sistem

```
                        +-----------------------+
                        |     Klien / curl /    |
                        |        Postman        |
                        +-----------+-----------+
                                    |
                                    v
                   +--------------------------------+
                   |     API Gateway (Port 3000)    |
                   |  - Routing /produk, /pesanan,  |
                   |    /pembayaran                 |
                   |  - POST /auth/token            |
                   |  - /metrics & /dashboard       |
                   +---+------------+------------+--+
                       |            |            |
          /produk*     |  /pesanan* |            | /pembayaran*
                       v            v            v
        +------------------+  +------------------+  +--------------------+
        | Katalog Produk   |  | Service Pesanan  |  | Service Pembayaran |
        |   (Port 3001)    |<-|   (Port 3002)    |<-|    (Port 3003)     |
        |  5 REST Endpoint |  |  5 REST Endpoint |  |   5 REST Endpoint  |
        |     (Publik)     |  |  (Proteksi JWT)  |  |   (Proteksi JWT)   |
        +------------------+  +------------------+  +--------------------+
```

## Struktur Repositori

```
.
├── gateway/
│   ├── server.js                 # API Gateway (routing, trace collector, metrics, dashboard)
│   └── dashboard.html            # Dasbor Observability (5 metrik + waterfall distributed trace)
├── services/
│   ├── katalog-produk/server.js  # Service Katalog Produk (5 endpoint REST, entitas Produk)
│   ├── pesanan/server.js         # Service Pesanan (5 endpoint REST, JWT, panggil Katalog)
│   └── pembayaran/server.js      # Service Pembayaran (5 endpoint REST, JWT, panggil Pesanan)
├── shared/
│   ├── jwt.js                    # Sign & verifikasi JWT (HMAC-SHA256 + validasi klaim exp)
│   ├── observability.js          # 5 metrik Prometheus + distributed span tracer
│   └── http-utils.js             # Utilitas HTTP JSON & inter-service client
├── openapi/
│   └── openapi.yaml              # Kontrak REST API lengkap (OpenAPI 3.0.3, 15 endpoint)
├── observability/
│   └── prometheus.yml            # Konfigurasi scraping Prometheus untuk 4 komponen
├── tests/
│   ├── integration-test.js       # Automated integration test (8 skenario sesuai soal)
│   ├── run-curl-tests.ps1        # Skrip uji manual 8 skenario menggunakan curl
│   └── postman_collection.json   # Koleksi Postman siap impor untuk 8 skenario
├── scripts/
│   └── start-all.js              # Launcher 3 service + API Gateway sekaligus
├── docs/
│   ├── LAPORAN_PROYEK.md         # Laporan lengkap menjawab 5 butir soal (Markdown)
│   └── LAPORAN_PROYEK.html       # Laporan siap cetak / Save as PDF untuk LMS UNUJA
├── Dockerfile
├── docker-compose.yml            # Stack lengkap: 3 service + Gateway + Prometheus + Grafana
└── package.json
```

## Cara Menjalankan

### Opsi 1: Lokal dengan Node.js (Tanpa Dependensi Eksternal)
1. Jalankan seluruh service dan API Gateway:
   ```bash
   npm start
   ```
2. Di terminal lain, jalankan 8 skenario integration test:
   ```bash
   npm test
   ```
   Atau dengan `curl` di PowerShell:
   ```powershell
   .\tests\run-curl-tests.ps1
   ```
3. Buka **Dasbor Observability** di browser:
   - Dashboard Visual (5 Metrik + Trace Antar-Service): `http://localhost:3000/dashboard`
   - Metrik Prometheus: `http://localhost:3000/metrics`
   - JSON Traces: `http://localhost:3000/observability/traces`

### Opsi 2: Menggunakan Docker Compose (dengan Prometheus & Grafana)
```bash
docker compose up --build
```
- API Gateway & Dashboard: `http://localhost:3000/dashboard`
- Prometheus: `http://localhost:9090`
- Grafana: `http://localhost:3005` (`admin` / `admin`)

## Ringkasan 8 Skenario Integration Test

| No | Skenario | Service Terlibat | Ekspektasi |
|---|---|---|---|
| 1 | `GET /produk` melalui gateway | Katalog Produk | `200 OK` |
| 2 | `POST /produk` dengan data valid | Katalog Produk | `201 Created` |
| 3 | `GET /produk/{id}` dengan id tidak ada | Katalog Produk | `404 Not Found` |
| 4 | `POST /pesanan` dengan token JWT valid | Pesanan & Katalog Produk | `201 Created` |
| 5 | `GET /pesanan/{id}` dengan id tidak ada | Pesanan | `404 Not Found` |
| 6 | `POST /pembayaran` dengan token JWT valid | Pembayaran & Pesanan | `201 Created` |
| 7 | `PUT /pembayaran/{id}/status` dengan token JWT kedaluwarsa | Pembayaran | `401 Unauthorized` |
| 8 | `GET /pesanan/{id}` tanpa token JWT | Pesanan | `401 Unauthorized` |
"# micro-tugas-2" 
