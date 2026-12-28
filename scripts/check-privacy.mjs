import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' })
  .split('\0').filter(Boolean);

const allowedRoot = new Set([
  '.gitignore', 'README.md', 'index.html', 'package.json', 'package-lock.json',
  'tsconfig.json', 'vite.config.ts', 'LICENSE',
]);
const icons = new Set(['public/icon-180.png', 'public/icon-192.png', 'public/icon-512.png']);

const problems = [];
for (const file of files) {
  const allowed =
    allowedRoot.has(file) ||
    icons.has(file) ||
    file === 'public/manifest.webmanifest' ||
    /^src\/.+\.(ts|tsx|css)$/.test(file) ||
    /^scripts\/.+\.mjs$/.test(file) ||
    /^\.github\/workflows\/.+\.yml$/.test(file);
  if (!allowed) {
    problems.push(`${file}: 不在允许发布的文件列表中`);
    continue;
  }
  if (icons.has(file) || !fs.existsSync(file)) continue;
  const content = fs.readFileSync(file, 'utf8');
  if (/gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9]{32,}/.test(content)) {
    problems.push(`${file}: 可能包含密钥`);
  }
  if (/[A-Z]:\\\\?(ClaudeDEV|GROK_DEV)/i.test(content)) {
    problems.push(`${file}: 包含本地路径`);
  }
}

if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`隐私检查通过，共 ${files.length} 个文件。`);
