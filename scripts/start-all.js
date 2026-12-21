const { spawn } = require('child_process');
const path = require('path');

const services = [
  { name: 'katalog-produk', script: path.join(__dirname, '..', 'services', 'katalog-produk', 'server.js') },
  { name: 'pesanan', script: path.join(__dirname, '..', 'services', 'pesanan', 'server.js') },
  { name: 'pembayaran', script: path.join(__dirname, '..', 'services', 'pembayaran', 'server.js') },
  { name: 'api-gateway', script: path.join(__dirname, '..', 'gateway', 'server.js') }
];

const children = [];

console.log('=== Memulai 3 Microservices + API Gateway ===');
for (const svc of services) {
  const child = spawn(process.execPath, [svc.script], {
    stdio: 'inherit',
    env: process.env
  });
  child.on('exit', (code) => {
    console.log(`[${svc.name}] berhenti dengan exit code ${code}`);
  });
  children.push(child);
}

function shutdown() {
  console.log('\nMenghentikan seluruh service...');
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
