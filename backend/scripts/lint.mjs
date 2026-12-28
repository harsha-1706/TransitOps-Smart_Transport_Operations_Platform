import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(__dirname, '..');

function collectFiles(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, ext));
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

const jsFiles = [
  ...collectFiles(path.join(backendRoot, 'src'), '.js'),
  ...collectFiles(path.join(backendRoot, 'tests'), '.js'),
  ...collectFiles(path.join(backendRoot, 'scripts'), '.mjs'),
];

for (const file of jsFiles) {
  execSync(`node --check "${file}"`, { stdio: 'pipe' });
}

for (const file of collectFiles(path.join(backendRoot, 'src'), '.js')) {
  const content = fs.readFileSync(file, 'utf8');
  if (/@supabase\/supabase-js|supabase\.co|sb_secret_|postgresql:\/\/.*:.*@/.test(content)) {
    throw new Error(`Forbidden Supabase reference or hardcoded credential detected in ${file}`);
  }
}

console.log(`Lint passed: ${jsFiles.length} backend JS/MJS files checked with zero syntax or security violations.`);
