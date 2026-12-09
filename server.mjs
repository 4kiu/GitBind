import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const exec = promisify(execFile);
const target = process.argv[2];
if (!target) throw new Error('Usage: node server.mjs <checkout path>');
const port = 4782;
const token = randomBytes(24).toString('hex');
const expected = Buffer.from('Bearer ' + token);

async function git(cwd, args, allowOne = false) {
  try {
    const { stdout } = await exec('git', ['--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
      cwd, windowsHide: true, maxBuffer: 2 * 1024 * 1024
    });
    return stdout;
  } catch (error) {
    if (allowOne && error.code === 1) return error.stdout;
    throw new Error(error.stderr?.trim() || 'Git could not complete the operation. The output may be too large.');
  }
}

const repo = (await git(path.resolve(target), ['rev-parse', '--show-toplevel'])).trimEnd();

async function status() {
  const fields = (await git(repo, ['status', '--porcelain=v1', '-z', '--branch', '-uall'])).split('\0');
  const branch = fields.shift().slice(3);
  const entries = [];
  for (let i = 0; i < fields.length - 1; i++) {
    const code = fields[i].slice(0, 2);
    const file = fields[i].slice(3);
    const from = /[RC]/.test(code) ? fields[++i] : undefined;
    entries.push({ code, file, from });
  }
  return { repo: path.basename(repo), branch, entries };
}

function json(res, statusCode, body) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function api(req, res, url) {
  const actual = Buffer.from(req.headers.authorization || '');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return json(res, 401, { error: 'Open GitBind using the current access link.' });
  }
  if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, await status());

  const diff = req.method === 'GET' && url.pathname === '/api/diff';
  const update = req.method === 'POST' && url.pathname === '/api/stage';
  if (!diff && !update) return json(res, 404, { error: 'Unknown action.' });
  const { file, side, code } = Object.fromEntries(url.searchParams);
  if (side !== 'changes' && side !== 'staged') return json(res, 400, { error: 'Invalid change group.' });
  const staged = side === 'staged';
  const entry = (await status()).entries.find(item => item.file === file);
  const visible = entry && (entry.code === '??' ? !staged : entry.code[staged ? 0 : 1] !== ' ');
  if (!visible || entry.code !== code) return json(res, 409, { error: 'The file changed. Refresh and try again.' });

  const files = entry.from ? [entry.from, entry.file] : [entry.file];
  if (diff) {
    const options = ['diff', '--no-ext-diff', '--no-textconv', '--no-color'];
    const patch = code === '??'
      ? await git(repo, [...options, '--no-index', '--', '/dev/null', file], true)
      : await git(repo, [...options, ...(staged ? ['--cached'] : []), '--', ...files]);
    return json(res, 200, { patch });
  }
  if (['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(code)) {
    return json(res, 409, { error: 'Resolve the merge conflict on your PC first.' });
  }
  if (staged) {
    const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], true);
    await git(repo, head ? ['restore', '--staged', '--', ...files] : ['rm', '--cached', '--', ...files]);
  } else {
    await git(repo, ['add', '-A', '--', ...files]);
  }
  return json(res, 200, await status());
}

const assets = new Map();
for (const [route, name, type] of [
  ['/', 'index.html', 'text/html'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/style.css', 'style.css', 'text/css']
]) {
  assets.set(route, { type, bytes: await readFile(new URL(name, import.meta.url)) });
}

let mutations = Promise.resolve();
createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      if (req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json') return json(res, 415, { error: 'Expected JSON request.' });
        const mutation = mutations.then(() => api(req, res, url));
        mutations = mutation.catch(() => {});
        return await mutation;
      }
      return await api(req, res, url);
    }
    const asset = assets.get(url.pathname);
    if (!asset || req.method !== 'GET') return json(res, 404, { error: 'Page not found.' });
    res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' });
    res.end(asset.bytes);
  } catch (error) {
    json(res, 400, { error: error.message });
  }
}).listen(port, '127.0.0.1', () => {
  console.log('GitBind checkout: ' + repo);
  console.log('Local access: http://127.0.0.1:' + port + '/#' + token);
  console.log('Append the same access fragment to your private Tailscale Serve URL.');
});
