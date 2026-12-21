# Skrip Pengujian 8 Skenario Integration Test menggunakan curl.exe (PowerShell)
$Gateway = "http://127.0.0.1:3000"

Write-Host "=== 0. Generate Token JWT Valid & Expired ===" -ForegroundColor Cyan
$validResp = curl.exe -s -X POST "$Gateway/auth/token" -H "Content-Type: application/json" -d '{\"user_id\":\"USR-001\",\"name\":\"Ahmad Fauzi\",\"role\":\"customer\",\"expired\":false}' | ConvertFrom-Json
$expiredResp = curl.exe -s -X POST "$Gateway/auth/token" -H "Content-Type: application/json" -d '{\"user_id\":\"USR-001\",\"name\":\"Ahmad Fauzi\",\"role\":\"customer\",\"expired\":true}' | ConvertFrom-Json

$ValidJwt = $validResp.access_token
$ExpiredJwt = $expiredResp.access_token

Write-Host "`n=== Skenario 1: GET /produk melalui gateway (Ekspektasi: 200 OK) ===" -ForegroundColor Yellow
curl.exe -i -s "$Gateway/produk"

Write-Host "`n`n=== Skenario 2: POST /produk dengan data valid (Ekspektasi: 201 Created) ===" -ForegroundColor Yellow
curl.exe -i -s -X POST "$Gateway/produk" -H "Content-Type: application/json" -d '{\"sku\":\"MON-004\",\"nama\":\"Monitor IPS 24 Inch\",\"kategori\":\"Elektronik\",\"harga\":2100000,\"stok\":25}'

Write-Host "`n`n=== Skenario 3: GET /produk/{id} dengan id tidak ada (Ekspektasi: 404 Not Found) ===" -ForegroundColor Yellow
curl.exe -i -s "$Gateway/produk/PRD-999"

Write-Host "`n`n=== Skenario 4: POST /pesanan dengan token JWT valid (Ekspektasi: 201 Created) ===" -ForegroundColor Yellow
curl.exe -i -s -X POST "$Gateway/pesanan" -H "Content-Type: application/json" -H "Authorization: Bearer $ValidJwt" -d '{\"produk_id\":\"PRD-001\",\"jumlah\":2,\"nama_pelanggan\":\"Ahmad Fauzi\"}'

Write-Host "`n`n=== Skenario 5: GET /pesanan/{id} dengan id tidak ada (Ekspektasi: 404 Not Found) ===" -ForegroundColor Yellow
curl.exe -i -s "$Gateway/pesanan/ORD-999" -H "Authorization: Bearer $ValidJwt"

Write-Host "`n`n=== Skenario 6: POST /pembayaran dengan token JWT valid (Ekspektasi: 201 Created) ===" -ForegroundColor Yellow
curl.exe -i -s -X POST "$Gateway/pembayaran" -H "Content-Type: application/json" -H "Authorization: Bearer $ValidJwt" -d '{\"pesanan_id\":\"ORD-001\",\"metode_pembayaran\":\"QRIS\"}'

Write-Host "`n`n=== Skenario 7: PUT /pembayaran/{id}/status dengan token JWT kedaluwarsa (Ekspektasi: 401 Unauthorized) ===" -ForegroundColor Yellow
curl.exe -i -s -X PUT "$Gateway/pembayaran/PAY-001/status" -H "Content-Type: application/json" -H "Authorization: Bearer $ExpiredJwt" -d '{\"status\":\"PAID\"}'

Write-Host "`n`n=== Skenario 8: GET /pesanan/{id} tanpa token JWT (Ekspektasi: 401 Unauthorized) ===" -ForegroundColor Yellow
curl.exe -i -s "$Gateway/pesanan/ORD-001"
Write-Host ""
