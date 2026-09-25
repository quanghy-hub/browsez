#!/usr/bin/env node
/**
 * Universal Test Runner for Browsez Ecosystem
 * Executes test suites across all 8 extensions (Chrome + Firefox), shared core, and unified worker.
 *
 * Usage:
 *   node scripts/test-all.mjs
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SHARED_ROOT = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(SHARED_ROOT, '..');

const testSuites = [
  {
    name: '@browsez/shared',
    dir: SHARED_ROOT,
    cmd: 'npm test',
    category: 'Core'
  },
  {
    name: '@browsez/worker',
    dir: path.join(SHARED_ROOT, 'worker'),
    cmd: 'npm test',
    category: 'Core'
  },
  // Chrome Extensions
  {
    name: 'chromez/homepage',
    dir: path.join(ROOT_DIR, 'chromez', 'homepage'),
    cmd: 'npm test',
    category: 'Chromium'
  },
  {
    name: 'chromez/gesture',
    dir: path.join(ROOT_DIR, 'chromez', 'gesture'),
    cmd: 'npm test',
    category: 'Chromium'
  },
  {
    name: 'chromez/session',
    dir: path.join(ROOT_DIR, 'chromez', 'session'),
    cmd: 'npm test',
    category: 'Chromium'
  },
  {
    name: 'chromez/Reel',
    dir: path.join(ROOT_DIR, 'chromez', 'Reel'),
    cmd: 'npm test',
    category: 'Chromium'
  },
  // Firefox Extensions
  {
    name: 'firefoxz/homepage',
    dir: path.join(ROOT_DIR, 'firefoxz', 'homepage'),
    cmd: 'npm test',
    category: 'Firefox'
  },
  {
    name: 'firefoxz/gesture',
    dir: path.join(ROOT_DIR, 'firefoxz', 'gesture'),
    cmd: 'npm test',
    category: 'Firefox'
  },
  {
    name: 'firefoxz/session',
    dir: path.join(ROOT_DIR, 'firefoxz', 'session'),
    cmd: 'npm test',
    category: 'Firefox'
  },
  {
    name: 'firefoxz/reel',
    dir: path.join(ROOT_DIR, 'firefoxz', 'reel'),
    cmd: 'python3 -m unittest discover -s tests -p "test_*.py"',
    category: 'Firefox'
  },
  // Mobile Extensions (Chromium: Quetta, Kiwi, Lemur)
  {
    name: 'mobile/homepage',
    dir: path.join(ROOT_DIR, 'mobile', 'homepage'),
    cmd: 'npm test',
    category: 'Mobile'
  },
  {
    name: 'mobile/gesture',
    dir: path.join(ROOT_DIR, 'mobile', 'gesture'),
    cmd: 'npm test',
    category: 'Mobile'
  },
  {
    name: 'mobile/session',
    dir: path.join(ROOT_DIR, 'mobile', 'session'),
    cmd: 'npm test',
    category: 'Mobile'
  }
];

console.log('\n================================================================');
console.log('🧪 BROWSEZ UNIVERSAL TEST RUNNER — ALL REPOSITORIES');
console.log('================================================================');

const results = [];
const overallStartTime = Date.now();

for (const suite of testSuites) {
  process.stdout.write(`▶ Testing [${suite.name}]... `);
  const suiteStartTime = Date.now();
  try {
    execSync(suite.cmd, { cwd: suite.dir, stdio: 'pipe' });
    const duration = Date.now() - suiteStartTime;
    console.log(`\x1b[32mPASSED\x1b[0m (${duration}ms)`);
    results.push({ ...suite, passed: true, duration });
  } catch (error) {
    const duration = Date.now() - suiteStartTime;
    console.log(`\x1b[31mFAILED\x1b[0m (${duration}ms)`);
    console.error(error.stdout?.toString() || error.stderr?.toString() || error.message);
    results.push({ ...suite, passed: false, duration, error: error.message });
  }
}

const totalDuration = ((Date.now() - overallStartTime) / 1000).toFixed(2);
const passedCount = results.filter((r) => r.passed).length;
const failedCount = results.filter((r) => !r.passed).length;

console.log('\n================================================================');
console.log('📊 BÁO CÁO TỔNG HỢP KIỂM THỬ TOÀN HỆ THỐNG');
console.log('================================================================');
console.log(`Thời gian chạy: ${totalDuration}s | Thành công: ${passedCount}/${results.length} suites\n`);

console.log('Danh mục       | Repository             | Thời gian | Kết quả');
console.log('---------------|------------------------|-----------|--------');
for (const r of results) {
  const cat = r.category.padEnd(14, ' ');
  const name = r.name.padEnd(22, ' ');
  const time = `${r.duration}ms`.padEnd(9, ' ');
  const status = r.passed ? '\x1b[32m✔ PASS\x1b[0m' : '\x1b[31m✘ FAIL\x1b[0m';
  console.log(`${cat} | ${name} | ${time} | ${status}`);
}

console.log('================================================================\n');

if (failedCount > 0) {
  process.exit(1);
} else {
  console.log(`🎉 TẤT CẢ ${results.length} TEST SUITES (CORE, WORKER & EXTENSIONS) ĐỀU ĐẠT 100% PASS!\n`);
  process.exit(0);
}
