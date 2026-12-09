const get = id => document.getElementById(id);
const fragment = location.hash.slice(1);
if (fragment) {
  localStorage.setItem('gitbind-token', fragment);
  history.replaceState(null, '', location.pathname);
}
const token = localStorage.getItem('gitbind-token') || '';
let selected;
let diffRequest = 0;

async function api(route, method = 'GET') {
  const response = await fetch('/api/' + route, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function announce(message) {
  get('message').textContent = message;
}

function render(data) {
  get('repo').textContent = data.repo + ' · ' + data.branch;
  for (const side of ['changes', 'staged']) {
    const staged = side === 'staged';
    const entries = data.entries.filter(({ code }) => code === '??' ? !staged : code[staged ? 0 : 1] !== ' ');
    const list = get(side);
    list.replaceChildren();
    get(side + '-count').textContent = entries.length;
    if (!entries.length) {
      const empty = document.createElement('li');
      empty.className = 'muted';
      empty.textContent = staged ? 'No staged changes.' : 'No unstaged changes.';
      list.append(empty);
    }
    for (const entry of entries) {
      const row = document.createElement('li');
      const button = document.createElement('button');
      const label = document.createElement('span');
      const detail = document.createElement('span');
      const badge = document.createElement('span');
      const code = entry.code === '??' ? '?' : entry.code[staged ? 0 : 1];
      badge.className = 'badge';
      badge.textContent = code;
      badge.setAttribute('aria-label', ({
        '?': 'Untracked', M: 'Modified', D: 'Deleted', A: 'Added',
        R: 'Renamed', C: 'Copied', U: 'Unmerged', T: 'Type changed'
      })[code] || code);
      label.textContent = entry.file.split('/').at(-1);
      detail.className = 'path';
      detail.textContent = entry.from ? 'From ' + entry.from : entry.file.split('/').slice(0, -1).join('/');
      label.append(detail);
      button.type = 'button';
      button.className = 'file';
      button.append(badge, label);
      button.addEventListener('click', () => openDiff(entry, side, button));
      row.append(button);
      list.append(row);
    }
  }
}

function closeDiff(restoreFocus = true) {
  diffRequest++;
  const previous = selected?.button;
  selected = undefined;
  get('review').hidden = true;
  if (restoreFocus) (previous?.isConnected ? previous : get('refresh')).focus();
}

async function openDiff(entry, side, button) {
  const request = ++diffRequest;
  const query = new URLSearchParams({ file: entry.file, code: entry.code, side });
  selected = { query, entry, side, button };
  get('review').hidden = false;
  get('filename').textContent = entry.file;
  get('filename').focus();
  get('patch').textContent = 'Loading diff…';
  get('apply').textContent = side === 'staged' ? 'Unstage' : 'Stage';
  get('apply').disabled = true;
  announce('');
  try {
    const { patch } = await api('diff?' + query);
    if (request !== diffRequest) return;
    const lines = document.createDocumentFragment();
    for (const line of (patch ? patch.trimEnd().split('\n') : ['No text diff available.'])) {
      const row = document.createElement('span');
      row.className = 'line';
      if (line.startsWith('+') && !line.startsWith('+++')) row.classList.add('add');
      if (line.startsWith('-') && !line.startsWith('---')) row.classList.add('remove');
      if (line.startsWith('@@')) row.classList.add('hunk');
      row.textContent = line;
      lines.append(row);
    }
    get('patch').replaceChildren(lines);
    get('apply').disabled = false;
  } catch (error) {
    if (request === diffRequest) get('patch').textContent = error.message;
  }
}

async function refresh() {
  get('refresh').disabled = true;
  announce('Loading changes…');
  try {
    const data = await api('status');
    closeDiff(false);
    render(data);
    announce('');
  } catch (error) {
    announce(error.message);
  } finally {
    get('refresh').disabled = false;
  }
}

get('refresh').addEventListener('click', refresh);
get('close').addEventListener('click', () => closeDiff());
get('apply').addEventListener('click', async () => {
  const choice = selected;
  get('apply').disabled = true;
  try {
    const data = await api('stage?' + choice.query, 'POST');
    render(data);
    if (selected === choice) closeDiff();
    announce((choice.side === 'staged' ? 'Unstaged ' : 'Staged ') + choice.entry.file);
  } catch (error) {
    announce(error.message);
    if (selected === choice) get('apply').disabled = false;
  }
});
refresh();
