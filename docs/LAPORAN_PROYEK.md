# LAPORAN PROYEK
## Rancangan Kontrak REST API dan API Gateway untuk 3 Service

- **Mata Kuliah**: MKU321419 — Arsitektur Microservice
- **Studi Kasus**: Sistem E-Commerce Sederhana (Katalog Produk, Pesanan, Pembayaran)
- **Kelompok**: *(Isi Nama & NIM Mahasiswa 1 dan Mahasiswa 2)*
- **Repositori**: https://github.com/qrinaja16-tech/micro-tugas-2

---

## Ringkasan Proyek

Proyek ini menerapkan konsep **REST API**, **API Gateway**, **autentikasi JWT (HS256)**, dan **Observability (5 metrik + distributed tracing)** pada sistem e-commerce sederhana yang dipecah menjadi 3 microservice independen:
1. **Service Katalog Produk** (`port 3001`) — 5 endpoint REST (publik).
2. **Service Pesanan** (`port 3002`) — 5 endpoint REST (terproteksi JWT).
3. **Service Pembayaran** (`port 3003`) — 5 endpoint REST (terproteksi JWT).

Seluruh permintaan klien masuk melalui satu pintu masuk yaitu **API Gateway** (`http://localhost:3000`). Kontrak API didokumentasikan menggunakan **OpenAPI 3.0.3** (`openapi/openapi.yaml`) dan telah diverifikasi melalui **8 skenario integration test** dengan hasil **8/8 LULUS**.

---

## Jawaban Butir Soal 1: Alasan Pembagian Domain Menjadi 3 Service dan Batas Entitas

### 1.1 Alasan Dekomposisi Domain (Bounded Context)
Domain e-commerce dipecah menjadi 3 service terpisah berdasarkan prinsip **Domain-Driven Design (Bounded Context)** dan **Single Responsibility Principle**:
1. **Karakteristik beban kerja (scalability) berbeda**: *Katalog Produk* didominasi operasi baca (*read-heavy*) yang tinggi dan bersifat publik, sedangkan *Pesanan* dan *Pembayaran* bersifat transaksional (*write-heavy*) dan sensitif terhadap keamanan.
2. **Isolasi keamanan**: Memisahkan *Katalog Produk* (tanpa JWT) dari *Pesanan* dan *Pembayaran* (wajib JWT) memperkecil permukaan serangan (*attack surface*) serta mempermudah penerapan kebijakan otorisasi dan audit.
3. **Kemandirian siklus hidup & deployment**: Perubahan metode pembayaran (misalnya penambahan QRIS/Virtual Account) pada *Service Pembayaran* tidak memengaruhi *Service Katalog Produk* maupun *Service Pesanan*.
4. **Isolasi kegagalan (*fault isolation*)**: Jika *Service Pembayaran* mengalami gangguan, pelanggan tetap dapat menjelajahi katalog produk melalui *Service Katalog Produk*.

### 1.2 Tabel Dekomposisi Service dan Batas Entitas (Tidak Tumpang Tindih)

Setiap service memiliki kepemilikan data eksklusif (*Database-per-Service / Store-per-Service*). Referensi antar-service hanya dilakukan melalui **ID referensi** dan komunikasi HTTP REST, tidak pernah berbagi tabel atau mengubah entitas milik service lain secara langsung.

| No | Nama Service | Port | Proteksi JWT | Entitas Eksklusif | Atribut Utama Entitas | Batas Tanggung Jawab (Tidak Tumpang Tindih) |
|---|---|---|---|---|---|---|
| 1 | **Service Katalog Produk** (`katalog-produk-service`) | `3001` | Tidak (Publik) | `Produk` | `id`, `sku`, `nama`, `kategori`, `harga`, `stok`, `deskripsi`, `created_at`, `updated_at` | Satu-satunya pemilik master data produk, harga katalog, dan stok. Tidak menyimpan data pesanan maupun pembayaran. |
| 2 | **Service Pesanan** (`pesanan-service`) | `3002` | **Ya (JWT HS256)** | `Pesanan` | `id`, `user_id`, `nama_pelanggan`, `produk_id` *(ref)*, `nama_produk_snapshot`, `harga_satuan_snapshot`, `jumlah`, `total_harga`, `status`, `created_at`, `updated_at` | Satu-satunya pemilik siklus hidup pesanan (`PENDING` → `PAID` → `SHIPPED` → `COMPLETED` / `CANCELLED`). Memvalidasi produk melalui API `GET /produk/{id}` dan menyimpan *snapshot* harga saat transaksi. |
| 3 | **Service Pembayaran** (`pembayaran-service`) | `3003` | **Ya (JWT HS256)** | `Pembayaran` | `id`, `pesanan_id` *(ref)*, `user_id`, `metode_pembayaran`, `jumlah_bayar`, `status`, `referensi_transaksi`, `paid_at`, `created_at`, `updated_at` | Satu-satunya pemilik transaksi pembayaran (`PENDING`, `PAID`, `FAILED`, `REFUNDED`). Memvalidasi tagihan pesanan via `GET /pesanan/{id}` dan menyinkronkan status pesanan saat pembayaran lunas. |

---

## Jawaban Butir Soal 2: 5 Endpoint pada Service Katalog Produk (HTTP Method, Status Code Sukses & Gagal)

Kontrak lengkap ketiga service (total 15 endpoint) ditulis dalam standar **OpenAPI 3.0.3** pada file `openapi/openapi.yaml`. Berikut rincian **5 endpoint REST** pada **Service Katalog Produk** yang diakses melalui API Gateway (`http://localhost:3000`):

| No | Endpoint | HTTP Method | Deskripsi | Status Code Sukses | Status Code Gagal |
|---|---|---|---|---|---|
| 1 | `/produk` | `GET` | Mengambil daftar seluruh produk (mendukung filter opsional `?kategori=...`) | `200 OK` | `500 Internal Server Error` |
| 2 | `/produk` | `POST` | Menambahkan produk baru ke katalog dengan validasi payload JSON | `201 Created` | `400 Bad Request` (field wajib kosong, `harga <= 0`, `stok < 0`, atau JSON tidak valid) |
| 3 | `/produk/{id}` | `GET` | Mengambil detail satu produk berdasarkan ID (`PRD-001`, dst.) | `200 OK` | `404 Not Found` (ID produk tidak ditemukan) |
| 4 | `/produk/{id}` | `PUT` | Memperbarui data produk berdasarkan ID | `200 OK` | `400 Bad Request` (data tidak valid), `404 Not Found` (ID tidak ditemukan) |
| 5 | `/produk/{id}` | `DELETE` | Menghapus produk dari katalog berdasarkan ID | `200 OK` | `404 Not Found` (ID produk tidak ditemukan) |

### Ringkasan 5 Endpoint Service Pesanan & 5 Endpoint Service Pembayaran
- **Service Pesanan (JWT)**: `GET /pesanan` (`200`/`401`), `POST /pesanan` (`201`/`400`/`401`/`404`), `GET /pesanan/{id}` (`200`/`401`/`404`), `PUT /pesanan/{id}/status` (`200`/`400`/`401`/`404`), `DELETE /pesanan/{id}` (`200`/`401`/`404`).
- **Service Pembayaran (JWT)**: `GET /pembayaran` (`200`/`401`), `POST /pembayaran` (`201`/`400`/`401`/`404`), `GET /pembayaran/{id}` (`200`/`401`/`404`), `PUT /pembayaran/{id}/status` (`200`/`400`/`401`/`404`), `DELETE /pembayaran/{id}` (`200`/`401`/`404`).

---

## Jawaban Butir Soal 3: Demonstrasi Alur Request Klien Melalui API Gateway ke Service Pesanan dan Service Pembayaran

### 3.1 Alur Routing & Komunikasi Antar-Service

1. **Alur `POST /pesanan` (Klien → API Gateway → Service Pesanan → Service Katalog Produk)**:
   - Klien mengirim `POST http://localhost:3000/pesanan` dengan header `Authorization: Bearer <valid_jwt>` dan body `{"produk_id": "PRD-004", "jumlah": 2}`.
   - **API Gateway** membangkitkan `X-Trace-Id` dan `X-Span-Id`, lalu merutekan prefix `/pesanan` ke `pesanan-service` (`http://127.0.0.1:3002/pesanan`).
   - **Service Pesanan** memverifikasi JWT, lalu memanggil `GET http://127.0.0.1:3001/produk/PRD-004` dengan meneruskan `X-Trace-Id` untuk memastikan produk tersedia dan mengambil harga terbaru.
   - Setelah valid, **Service Pesanan** menyimpan entitas `Pesanan` baru dan mengembalikan `201 Created` melalui API Gateway ke klien.

2. **Alur `POST /pembayaran` (Klien → API Gateway → Service Pembayaran → Service Pesanan)**:
   - Klien mengirim `POST http://localhost:3000/pembayaran` dengan header `Authorization: Bearer <valid_jwt>` dan body `{"pesanan_id": "ORD-002", "metode_pembayaran": "QRIS"}`.
   - **API Gateway** merutekan prefix `/pembayaran` ke `pembayaran-service` (`http://127.0.0.1:3003/pembayaran`) beserta `X-Trace-Id`.
   - **Service Pembayaran** memverifikasi JWT, lalu memanggil `GET http://127.0.0.1:3002/pesanan/ORD-002` (meneruskan header `Authorization` dan `X-Trace-Id`) untuk memvalidasi keberadaan pesanan dan total tagihan.
   - **Service Pembayaran** membuat transaksi pembayaran berstatus `PENDING` dan mengembalikan `201 Created` melalui API Gateway ke klien.

### 3.2 Hasil Pengujian 8 Skenario Integration Test

Pengujian dijalankan menggunakan `node tests/integration-test.js` (juga tersedia via `tests/run-curl-tests.ps1` dan `tests/postman_collection.json`):

| No | Skenario Integration Test | Service Terlibat | Ekspektasi | Aktual | Trace ID | Hasil |
|---|---|---|---|---|---|---|
| 1 | `GET /produk` melalui gateway | Katalog Produk | `200 OK` | `200 OK` | `d95e03dceca9570ae70ae55c934f67f0` | **PASS** |
| 2 | `POST /produk` dengan data valid | Katalog Produk | `201 Created` | `201 Created` | `21a1f0b2a5ba54d61bde5573c5a7b137` | **PASS** |
| 3 | `GET /produk/{id}` dengan id tidak ada | Katalog Produk | `404 Not Found` | `404 Not Found` | `8d05c52033ac809422afd37a785c441b` | **PASS** |
| 4 | `POST /pesanan` dengan token JWT valid | Pesanan dan Katalog Produk | `201 Created` | `201 Created` | `4c6f4e21e64cac2788272ec9922f0da4` | **PASS** |
| 5 | `GET /pesanan/{id}` dengan id tidak ada | Pesanan | `404 Not Found` | `404 Not Found` | `1a1d9d07c72a967b180e1c785554ed94` | **PASS** |
| 6 | `POST /pembayaran` dengan token JWT valid | Pembayaran dan Pesanan | `201 Created` | `201 Created` | `57a51828dd173d005ebc3ab9af008dcd` | **PASS** |
| 7 | `PUT /pembayaran/{id}/status` dengan token JWT kedaluwarsa | Pembayaran | `401 Unauthorized` | `401 Unauthorized` | `3d0d18a343982322bd43183c528619ad` | **PASS** |
| 8 | `GET /pesanan/{id}` tanpa token JWT | Pesanan | `401 Unauthorized` | `401 Unauthorized` | `4b859bc033dfc6cbc7d3b5508843c2ff` | **PASS** |

**Ringkasan**: **8/8 skenario LULUS (100%)**.

---

## Jawaban Butir Soal 4: Verifikasi Tanda Tangan JWT dan Penolakan Token Kedaluwarsa pada Service Pembayaran

Pada `services/pembayaran/server.js`, setiap request ke endpoint `/pembayaran*` wajib melewati fungsi `extractBearerToken(req)` dan `verifyJwt(token)` di `shared/jwt.js` sebelum logika bisnis dijalankan. Tahapannya adalah sebagai berikut:

1. **Ekstraksi Header `Authorization`**: Mengambil token dari format `Bearer <token>`. Jika header kosong atau tidak sesuai format, langsung ditolak dengan **`401 Unauthorized`** (`reason: "missing_token"`).
2. **Validasi Struktur & Algoritma**: Token dipecah menjadi 3 segmen Base64URL: `encodedHeader.encodedPayload.encodedSignature`. Header di-decode dan dicek bahwa `header.alg === "HS256"` (mencegah serangan *algorithm confusion* seperti `alg: none`).
3. **Verifikasi Tanda Tangan Digital (*Signature Verification*)**:
   - Service menghitung ulang HMAC-SHA256 atas `signingInput = encodedHeader + "." + encodedPayload` menggunakan `JWT_SECRET` bersama.
   - Hasil signature yang diharapkan dibandingkan dengan `encodedSignature` dari token menggunakan **`crypto.timingSafeEqual()`** (perbandingan *constant-time* untuk mencegah *timing side-channel attack*).
   - Jika panjang buffer berbeda atau signature tidak cocok, request ditolak dengan **`401 Unauthorized`** (`reason: "invalid_signature"`).
4. **Verifikasi Klaim Kedaluwarsa (`exp`)**:
   - Mengambil waktu server saat ini dalam satuan detik Unix: `nowSec = Math.floor(Date.now() / 1000)`.
   - Memeriksa keberadaan tipe numerik `payload.exp` dan mengecek kondisi **`nowSec >= payload.exp`**.
   - Jika token sudah kedaluwarsa (seperti pada Skenario 7), Service Pembayaran mencatat metrik `jwt_auth_failures_total{service="pembayaran-service",reason="token_expired"}` dan menolak request dengan **`401 Unauthorized`**:
     ```json
     {
       "status": "error",
       "error": "UNAUTHORIZED",
       "reason": "token_expired",
       "message": "Token JWT sudah kedaluwarsa (exp=..., now=...)."
     }
     ```

---

## Jawaban Butir Soal 5: 5 Metrik Observability dan 1 Trace Perjalanan Request Antar-Service

Observability diterapkan pada seluruh 4 komponen (API Gateway + 3 Microservice) dengan endpoint Prometheus `/metrics`, agregasi JSON `/observability/metrics`, dan dasbor visual real-time di `http://localhost:3000/dashboard` (serta konfigurasi Prometheus + Grafana pada `docker-compose.yml` dan `observability/prometheus.yml`).

### 5.1 Lima (5) Metrik Observability yang Dipasang

| No | Nama Metrik | Tipe | Deskripsi & Kegunaan | Nilai Agregat Hasil Uji 8 Skenario |
|---|---|---|---|---|
| 1 | `http_requests_total` | Counter | Total seluruh request HTTP per service, method, route, dan status code | `20` request (termasuk panggilan internal antar-service) |
| 2 | `http_request_duration_ms` | Histogram | Distribusi latensi pemrosesan request (bucket 10–1000 ms, sum, count, rata-rata) | Rata-rata `7.6 ms` di API Gateway |
| 3 | `http_errors_total` | Counter | Total respons gagal (`4xx` / `5xx`) untuk memantau *error rate* | `8` error (termasuk 404 & 401 pada gateway + downstream) |
| 4 | `jwt_auth_failures_total` | Counter | Total penolakan autentikasi JWT berdasarkan alasan (`missing_token`, `invalid_signature`, `token_expired`) | `2` penolakan (`token_expired` di Pembayaran & `missing_token` di Pesanan) |
| 5 | `inter_service_calls_total` | Counter | Total panggilan HTTP keluar antar-service (Gateway → Services, Pesanan → Katalog, Pembayaran → Pesanan) | `10` panggilan antar-service |

### 5.2 Contoh 1 Trace Perjalanan Request Antar-Service (Skenario 6: `POST /pembayaran`)

Saat klien memanggil `POST /pembayaran` dengan JWT valid, API Gateway membangkitkan `Trace-ID: 57a51828dd173d005ebc3ab9af008dcd` dan meneruskannya ke Service Pembayaran lalu ke Service Pesanan. Berikut 3 span yang terekam pada dasbor:

| Urutan | Service | Operasi | Span ID | Parent Span ID | Offset | Durasi | Status |
|---|---|---|---|---|---|---|---|
| 1 | `api-gateway` | `POST /pembayaran -> pembayaran-service` | `def252ba80f31d85` | `null` *(root)* | `0 ms` | `23 ms` | `201` |
| 2 | `pembayaran-service` | `POST /pembayaran` | `23d0cde2793ddf8c` | `def252ba80f31d85` | `+6 ms` | `15 ms` | `201` |
| 3 | `pesanan-service` | `GET /pesanan/{id}` | `13e3ded8935f2fb7` | `23d0cde2793ddf8c` | `+16 ms` | `1 ms` | `200` |

Visualisasi *waterfall timeline*:
```text
Trace ID: 57a51828dd173d005ebc3ab9af008dcd (Total: 23 ms, 3 spans)
api-gateway        |==================================================| 23 ms (201)
pembayaran-service       |==================================|           15 ms (201)
pesanan-service                                    |====|                1 ms (200)
```

---

## Lampiran: Cara Menjalankan & Memverifikasi Proyek
1. Jalankan semua service: `npm start` (atau `docker compose up --build`).
2. Jalankan 8 skenario integration test: `npm test` atau `.\tests\run-curl-tests.ps1`.
3. Buka Dasbor Observability di browser: `http://localhost:3000/dashboard` untuk melihat 5 metrik dan grafik *waterfall trace* antar-service secara langsung.
