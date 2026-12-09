import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir, networkInterfaces } from 'node:os';
import path from 'node:path';

const exec = promisify(execFile);
const [firstArgument, checkoutArgument] = process.argv.slice(2);
const dev = firstArgument === '--dev';
const target = dev ? checkoutArgument : firstArgument;
const port = 5173;
const stateDir = path.join(process.env.LOCALAPPDATA || homedir(), '.gitbind');
const stateFile = path.join(stateDir, 'settings.json');
let settings;
try {
  settings = JSON.parse(await readFile(stateFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

async function saveSettings(next) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const temporary = stateFile + '.' + randomBytes(8).toString('hex');
  await writeFile(temporary, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
  try {
    await rename(temporary, stateFile);
  } finally {
    await unlink(temporary).catch(() => {});
  }
  settings = next;
}

const token = settings?.token || randomBytes(24).toString('hex');
const expected = Buffer.from('Bearer ' + token);
const tailscale = await tailscaleConnection();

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

async function repositoryRoot(folder) {
  return (await git(path.resolve(folder), ['rev-parse', '--show-toplevel'])).trimEnd();
}

const initialRepo = target || !settings ? await repositoryRoot(target || process.cwd()) : settings.active;
if (!settings || initialRepo !== settings.active) {
  const folders = Array.from(new Set([...(settings?.folders || []), initialRepo]));
  await saveSettings({ token, active: initialRepo, folders });
}

function repositories() {
  return { active: settings.active, folders: settings.folders };
}

async function status(repo) {
  const fields = (await git(repo, ['status', '--porcelain=v1', '-z', '--branch', '-uall'])).split('\0');
  const branch = fields.shift().slice(3);
  const entries = [];
  for (let i = 0; i < fields.length - 1; i++) {
    const code = fields[i].slice(0, 2);
    const file = fields[i].slice(3);
    const from = /[RC]/.test(code) ? fields[++i] : undefined;
    entries.push({ code, file, from });
  }
  return { repo: path.basename(repo), folder: repo, branch, entries };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= 16384) chunks.push(chunk);
  }
  if (size > 16384) throw new Error('The request is too large.');
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {};
}
function json(res, statusCode, body) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function api(req, res, url) {
  const actual = Buffer.from(req.headers.authorization || '');
  const paired = actual.length === expected.length && timingSafeEqual(actual, expected);
  const sameAccount = tailscale?.login && req.socket.remoteAddress === '127.0.0.1'
    && req.headers['tailscale-user-login'] === tailscale.login;
  const fromServe = sameAccount && (req.method === 'GET' || req.headers.origin === tailscale.url.origin);
  if (!paired && !fromServe) {
    let error = 'GitBind could not read the PC’s Tailscale account. Check the Automatic Tailscale access line in the PC terminal.';
    if (tailscale?.login) {
      const login = req.headers['tailscale-user-login'];
      if (req.socket.remoteAddress !== '127.0.0.1' || !login) {
        error = 'This request arrived without a Tailscale identity. Open the exact Phone access · Tailscale address shown on your PC.';
      } else if (!sameAccount) {
        error = 'Your phone reached GitBind through Tailscale, but it is signed in with a different account from your PC.';
      } else {
        error = 'Open GitBind from the original Tailscale address before making changes.';
      }
    }
    return json(res, 401, { error });
  }
  if (url.pathname === '/api/repositories') {
    if (req.method === 'GET') return json(res, 200, repositories());
    if (req.method === 'POST') {
      const { folder } = await readBody(req);
      if (typeof folder !== 'string' || !path.isAbsolute(folder)) {
        return json(res, 400, { error: 'Enter the full folder path on the PC running GitBind.' });
      }
      const active = await repositoryRoot(folder);
      const changeStatus = await status(active);
      await saveSettings({ ...settings, active, folders: Array.from(new Set([...settings.folders, active])) });
      return json(res, 200, { ...repositories(), changeStatus });
    }
  }
  const repo = settings.active;
  if (req.method === 'GET' && url.pathname === '/api/status') return json(res, 200, await status(repo));
  if (url.searchParams.get('repo') !== repo) {
    return json(res, 409, { error: 'The active repository changed. Refresh before continuing.' });
  }
  if (req.method === 'POST' && url.pathname === '/api/commit') {
    const { message } = await readBody(req);
    if (typeof message !== 'string' || !message.trim() || message.includes('\0')) {
      return json(res, 400, { error: 'Enter a valid commit message.' });
    }
    await git(repo, ['commit', '-m', message]);
    return json(res, 200, { changeStatus: await status(repo).catch(() => null) });
  }

  const diff = req.method === 'GET' && url.pathname === '/api/diff';
  const update = req.method === 'POST' && url.pathname === '/api/stage';
  const discard = req.method === 'POST' && url.pathname === '/api/discard';
  if (!diff && !update && !discard) return json(res, 404, { error: 'Unknown action.' });
  const { file, side, code } = Object.fromEntries(url.searchParams);
  if (side !== 'changes' && side !== 'staged') return json(res, 400, { error: 'Invalid change group.' });
  const staged = side === 'staged';
  const entry = (await status(repo)).entries.find(item => item.file === file);
  const visible = entry && (entry.code === '??' ? !staged : entry.code[staged ? 0 : 1] !== ' ');
  if (!visible || entry.code !== code) return json(res, 409, { error: 'The file changed. Refresh and try again.' });

  const files = entry.from && /[RC]/.test(code[staged ? 0 : 1])
    ? [entry.from, entry.file]
    : [entry.file];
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
  if (discard) {
    if (staged) return json(res, 400, { error: 'Discard is available for unstaged changes.' });
    if (code === '??') {
      await unlink(path.join(repo, entry.file));
    } else {
      await git(repo, ['restore', '--worktree', '--', ...files]);
    }
    return json(res, 200, await status(repo));
  }
  if (staged) {
    const head = await git(repo, ['rev-parse', '--verify', '--quiet', 'HEAD'], true);
    await git(repo, head ? ['restore', '--staged', '--', ...files] : ['rm', '--cached', '--', ...files]);
  } else {
    await git(repo, ['add', '-A', '--', ...files]);
  }
  return json(res, 200, await status(repo));
}

const assets = new Map();
for (const [route, name, type] of [
  ['/', 'index.html', 'text/html'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/style.css', 'style.css', 'text/css']
]) {
  const file = new URL(name, import.meta.url);
  assets.set(route, { type, file, bytes: dev ? undefined : await readFile(file) });
}

async function assetVersion() {
  const versions = await Promise.all(Array.from(assets.values(), async ({ file }) => {
    const { mtimeNs, size } = await stat(file, { bigint: true });
    return mtimeNs + ':' + size;
  }));
  return versions.join(',');
}

let mutations = Promise.resolve();
createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/dev/version' && req.method === 'GET') {
      if (!dev) return json(res, 404, { error: 'Live reload is disabled.' });
      return json(res, 200, { version: await assetVersion() });
    }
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
    const version = dev && url.pathname === '/' ? await assetVersion() : undefined;
    const bytes = dev ? await readFile(asset.file) : asset.bytes;
    const body = version
      ? bytes.toString('utf8').replace('<head>', '<head><meta name="gitbind-dev" content="' + version + '">')
      : bytes;
    res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8' });
    res.end(body);
  } catch (error) {
    json(res, 400, { error: error.message });
  }
}).listen(port, dev && !tailscale?.login ? '0.0.0.0' : '127.0.0.1', () => {
  console.log('GitBind checkout: ' + settings.active);
  console.log('Local access: http://localhost:' + port + '/#' + token);
  if (dev && !tailscale?.login) {
    for (const [name, addresses] of Object.entries(networkInterfaces())) {
      for (const { address, family, internal } of addresses) {
        if (family !== 'IPv4' || internal) continue;
        console.log('Phone setup · ' + name + ' (same network): http://' + address + ':' + port + '/#' + token);
      }
    }
  }
  if (tailscale?.login) {
    console.log('Phone access · Tailscale: ' + tailscale.url.href);
  } else {
    console.log('Automatic Tailscale access unavailable: ' + (tailscale
      ? 'GitBind could not identify the PC’s Tailscale account.'
      : 'GitBind could not find a private Tailscale HTTPS proxy for port ' + port + '.'));
  }
  if (tailscale?.url) {
    console.log('Phone setup link for another browser or account: ' + tailscale.url.href + '#' + token);
  }
});

async function tailscaleConnection() {
  const candidates = ['tailscale'];
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    candidates.push(path.join(process.env.ProgramFiles, 'Tailscale', 'tailscale.exe'));
  }
  for (const command of candidates) {
    let status;
    try {
      const { stdout } = await exec(command, ['status', '--json'], { timeout: 3000, windowsHide: true });
      status = JSON.parse(stdout);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      return;
    }
    const hostname = status?.Self?.DNSName?.replace(/\.$/, '').toLowerCase();
    if (status?.BackendState !== 'Running' || !hostname || !/^[a-z0-9.-]+\.ts\.net$/.test(hostname)) return;
    const owner = status.User?.[status.Self.UserID]?.LoginName;
    const login = !status.Self.Tags?.length && typeof owner === 'string' && owner ? owner : undefined;
    const url = new URL('https://' + hostname + '/');

    // Serve discovery is only needed for custom HTTPS ports. Authentication
    // uses the header Serve adds to loopback requests from the PC's owner.
    try {
      const { stdout } = await exec(command, ['serve', 'status', '--json'], { timeout: 3000, windowsHide: true });
      const config = JSON.parse(stdout || '{}');
      for (const [host, site] of Object.entries(config?.Web || {})) {
        if (!host.startsWith(hostname + ':')) continue;
        const listenPort = host.slice(hostname.length + 1);
        if (!/^\d{1,5}$/.test(listenPort) || Number(listenPort) > 65535
          || config.AllowFunnel?.[host] || !config.TCP?.[listenPort]?.HTTPS) continue;
        const proxy = site.Handlers?.['/']?.Proxy?.replace(/\/$/, '');
        if (proxy === 'http://127.0.0.1:' + port || proxy === 'http://localhost:' + port) {
          url.port = listenPort;
          break;
        }
      }
    } catch {
      // The default Serve URL is still usable when its configuration cannot be read.
    }
    return { url, login };
  }
}
