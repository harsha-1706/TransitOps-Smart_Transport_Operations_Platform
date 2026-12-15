import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

console.log('1. Checking JavaScript syntax across all modules...');
const jsFiles = [];
function collectJs(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectJs(full);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) jsFiles.push(full);
  }
}
collectJs(path.join(rootDir, 'js'));
collectJs(path.join(rootDir, 'scripts'));

for (const file of jsFiles) {
  execSync(`node --check "${file}"`, { stdio: 'pipe' });
}
console.log(`   PASS: ${jsFiles.length} JS/MJS files passed syntax check.`);

console.log('2. Running production build (`npm run build`)...');
execSync('node scripts/build.mjs', { cwd: rootDir, stdio: 'inherit' });

const distDir = path.join(rootDir, 'dist');
assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'dist/index.html missing');
assert.ok(fs.existsSync(path.join(distDir, 'css', 'styles.css')), 'dist/css/styles.css missing');
assert.ok(fs.existsSync(path.join(distDir, 'js', 'app.js')), 'dist/js/app.js missing');
assert.ok(fs.existsSync(path.join(distDir, 'js', 'env.js')), 'dist/js/env.js missing');

console.log('3. Scanning dist/ for accidental secret leakage...');
function scanNoSecrets(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) scanNoSecrets(full);
    else if (/\.(html|js|css|json)$/i.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      assert.ok(!text.includes('sb_secret_'), `Found sb_secret_ in ${full}`);
      assert.ok(!text.includes('SUPABASE_SERVICE_ROLE_KEY'), `Found SUPABASE_SERVICE_ROLE_KEY in ${full}`);
    }
  }
}
scanNoSecrets(distDir);
console.log('   PASS: No secrets present in dist/ bundle.');

console.log('4. Verifying RBAC permission matrix definitions...');
const perms = await import('../js/permissions.js');
assert.deepEqual(perms.ROLE_MODULES.Manager.length, 8);
assert.ok(perms.canAccessModule('Safety Officer', 'maintenance'));
assert.ok(!perms.canAccessModule('Safety Officer', 'finance'));
assert.ok(perms.canAccessModule('Dispatcher', 'trips'));
assert.ok(!perms.canAccessModule('Dispatcher', 'maintenance'));
assert.ok(perms.canAccessModule('Financial Analyst', 'reports'));
assert.ok(!perms.canAccessModule('Financial Analyst', 'drivers'));
console.log('   PASS: Frontend RBAC permissions match Phase 4 specification.');

console.log('5. Verifying static server serves index.html and modules over HTTP...');
const server = http.createServer((req, res) => {
  const reqPath = req.url === '/' ? '/index.html' : req.url.split('?')[0];
  const filePath = path.join(distDir, reqPath);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    res.writeHead(200);
    fs.createReadStream(filePath).pipe(res);
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const indexRes = await fetch(`http://127.0.0.1:${port}/`);
assert.equal(indexRes.status, 200);
const html = await indexRes.text();
assert.ok(html.includes('TransitOps'), 'index.html missing TransitOps branding');
assert.ok(html.includes('leaflet'), 'index.html missing Leaflet');
assert.ok(html.includes('chart.js'), 'index.html missing Chart.js');
server.close();
console.log('   PASS: HTTP serving verified.\nALL FRONTEND SMOKE CHECKS PASSED.');
