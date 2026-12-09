const get = id => document.getElementById(id);
const fragment = location.hash.slice(1);
if (/^[a-f0-9]{48}$/.test(fragment)) {
  localStorage.setItem('gitbind-token', fragment);
  history.replaceState(null, '', location.pathname);
}
let token = localStorage.getItem('gitbind-token') || '';
let selected;
let diffRequest = 0;
let updating = false;
let stagedCount = 0;
let activeFolder;

async function api(route, method = 'GET', body) {
  const url = new URL('/api/' + route, location.origin);
  if (activeFolder) url.searchParams.set('repo', activeFolder);
  const response = await fetch(url, {
    method,
    body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  });
  const data = await response.json();
  if (response.status === 401) {
    token = '';
    localStorage.removeItem('gitbind-token');
    get('sign-in').hidden = false;
    get('source-control').hidden = true;
    get('repository-picker').hidden = true;
    get('repo').textContent = '';
    get('pairing-help').textContent = data.error;
    closeDiff(false);
    const error = new Error(data.error);
    error.status = 401;
    throw error;
  }
  if (!response.ok) throw new Error(data.error);
  return data;
}

function announce(message) {
  get('message').textContent = message;
}

function updateCommitButton() {
  get('commit').disabled = updating || !stagedCount || !get('commit-message').value.trim();
}

function render(data) {
  if (activeFolder !== data.folder) {
    activeFolder = data.folder;
    get('commit-message').value = localStorage.getItem('gitbind-draft:' + activeFolder) || '';
  }
  get('repo').textContent = data.repo + ' · ' + data.branch;
  for (const side of ['changes', 'staged']) {
    const staged = side === 'staged';
    const entries = data.entries.filter(({ code }) => code === '??' ? !staged : code[staged ? 0 : 1] !== ' ');
    if (staged) stagedCount = entries.length;
    const list = get(side);
    list.replaceChildren();
    get(side + '-count').textContent = entries.length;
    renderGroupActions(side, entries);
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
      const kind = document.createElement('span');
      const filename = entry.file.split('/').at(-1);
      const extension = filename.includes('.') ? filename.split('.').at(-1).toLowerCase() : '';
      const [symbol, family] = ({
        js: ['JS', 'script'], mjs: ['JS', 'script'], cjs: ['JS', 'script'],
        html: ['‹/›', 'markup'], css: ['{ }', 'style'], json: ['⬡', 'data'], md: ['M↓', 'docs'],
        __proto__: null
      })[extension] || ['▫', 'generic'];
      kind.className = 'file-kind';
      kind.dataset.family = family;
      kind.textContent = symbol;
      kind.setAttribute('aria-hidden', 'true');
      const badge = document.createElement('span');
      const code = entry.code === '??' ? 'U' : entry.code[staged ? 0 : 1];
      badge.className = 'badge';
      badge.dataset.status = code;
      badge.textContent = code;
      badge.setAttribute('aria-label', entry.code === '??' ? 'Untracked' : ({ M: 'Modified', D: 'Deleted', A: 'Added',
        R: 'Renamed', C: 'Copied', U: 'Unmerged', T: 'Type changed'
      })[code] || code);
      label.textContent = filename;
      detail.className = 'path';
      detail.textContent = entry.from ? 'From ' + entry.from : entry.file.split('/').slice(0, -1).join('/');
      label.append(detail);
      button.type = 'button';
      button.className = 'file';
      button.append(kind, label);
      button.addEventListener('click', () => openDiff(entry, side, button));
      row.className = 'file-row';
      const actions = document.createElement('div');
      actions.className = 'row-actions';
      const action = staged ? 'Unstage' : 'Stage';
      const conflict = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(entry.code);
      if (!staged && !conflict) {
        actions.append(rowAction('↶', 'Discard changes', entry, control => {
          const prompt = entry.code === '??'
            ? 'Permanently delete the untracked file ' + entry.file + '?'
            : 'Discard all unstaged changes to ' + entry.file + '? Staged changes will be kept.';
          if (window.confirm(prompt)) updateFile(entry, side, control, 'discard');
        }));
      }
      if (!conflict) {
        actions.append(rowAction(staged ? '−' : '+', action, entry, control => updateFile(entry, side, control)));
      }
      actions.append(badge);
      row.append(button, actions);
      list.append(row);
    }
  }
  updateCommitButton();
}

function rowAction(icon, label, entry, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'row-action';
  button.textContent = icon;
  button.title = label;
  button.setAttribute('aria-label', entry ? label + ' for ' + entry.file : label);
  button.addEventListener('click', () => onClick(button));
  return button;
}

function renderGroupActions(side, entries) {
  const staged = side === 'staged';
  const actions = get(side + '-actions');
  actions.replaceChildren();
  const editable = entries.filter(({ code }) => !['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'].includes(code));
  if (!staged) {
    const discard = rowAction('↶', 'Discard all unstaged changes', null, button => {
      const suffix = editable.some(({ code }) => code === '??') ? ' Untracked files will be permanently deleted.' : '';
      if (window.confirm('Discard unstaged changes from ' + editable.length + ' files? Staged edits will be kept.' + suffix)) {
        updateGroup(side, editable, button, 'discard');
      }
    });
    discard.disabled = editable.length === 0;
    actions.append(discard);
  }
  const stage = rowAction(staged ? '−' : '+', staged ? 'Unstage all' : 'Stage all', null,
    button => updateGroup(side, editable, button, 'stage'));
  stage.disabled = editable.length === 0;
  actions.append(stage);
}

async function updateGroup(side, entries, button, operation) {
  if (updating) return;
  updating = true;
  updateCommitButton();
  button.disabled = true;
  get('source-control').setAttribute('aria-busy', 'true');
  const verb = operation === 'discard' ? 'Discarded changes from' : side === 'staged' ? 'Unstaged' : 'Staged';
  let count = 0;
  let data;
  try {
    for (const { file, code } of entries) {
      const query = new URLSearchParams({ file, code, side });
      data = await api(operation + '?' + query, 'POST');
      count++;
    }
    announce(verb + ' ' + count + ' files.');
  } catch (error) {
    announce(verb + ' ' + count + ' of ' + entries.length + ' files. ' + error.message);
  } finally {
    if (data && !get('source-control').hidden) {
      closeDiff(false);
      render(data);
      if (document.activeElement === document.body) {
        document.querySelector('.group-toggle[aria-controls="' + side + '"]').focus({ preventScroll: true });
      }
    }
    if (button.isConnected) button.disabled = false;
    get('source-control').removeAttribute('aria-busy');
    updating = false;
    updateCommitButton();
  }
}

async function updateFile(entry, side, button, operation = 'stage') {
  if (updating) return;
  const hadFocus = document.activeElement === button;
  updating = true;
  updateCommitButton();
  get('source-control').setAttribute('aria-busy', 'true');
  button.disabled = true;
  const query = new URLSearchParams({ file: entry.file, code: entry.code, side });
  const verb = operation === 'discard' ? 'Discarded changes to' : side === 'staged' ? 'Unstaged' : 'Staged';
  try {
    const data = await api(operation + '?' + query, 'POST');
    const active = document.activeElement;
    if (selected?.entry?.file === entry.file) closeDiff(false);
    render(data);
    if (active === button || (hadFocus && active === document.body)) {
      document.querySelector('.group-toggle[aria-controls="' + side + '"]').focus({ preventScroll: true });
    }
    announce(verb + ' ' + entry.file);
  } catch (error) {
    announce(error.message);
  } finally {
    updating = false;
    updateCommitButton();
    get('source-control').removeAttribute('aria-busy');
    if (button.isConnected) button.disabled = false;
  }
}

function closeDiff(restoreFocus = true) {
  diffRequest++;
  const previous = selected?.button;
  selected = undefined;
  get('review').hidden = true;
  if (restoreFocus) (previous?.isConnected ? previous : get('refresh')).focus();
}

function renderPatch(patch) {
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
}

async function openDiff(entry, side, button) {
  const request = ++diffRequest;
  const query = new URLSearchParams({ file: entry.file, code: entry.code, side });
  selected = { entry, side, button };
  get('review').hidden = false;
  get('filename').textContent = entry.file;
  get('filename').focus();
  get('patch').textContent = 'Loading diff…';
  get('apply').hidden = false;
  get('apply').textContent = side === 'staged' ? 'Unstage' : 'Stage';
  get('apply').disabled = true;
  announce('');
  try {
    const { patch } = await api('diff?' + query);
    if (request !== diffRequest) return;
    renderPatch(patch);
    get('apply').disabled = false;
  } catch (error) {
    if (request === diffRequest) get('patch').textContent = error.message;
  }
}

async function refresh() {
  if (updating || get('refresh').disabled) return;
  get('refresh').disabled = true;
  announce('Loading changes…');
  try {
    const repositories = await api('repositories');
    renderRepositories(repositories);
    const data = await api('status');
    closeDiff(false);
    render(data);
    get('pairing-form').reset();
    get('paste-setup').open = false;
    get('sign-in').hidden = true;
    get('source-control').hidden = false;
    announce('');
  } catch (error) {
    get('source-control').hidden = true;
    closeDiff(false);
    announce(error.status === 401 ? '' : error.message);
  } finally {
    get('refresh').disabled = false;
  }
}

function renderRepositories({ folders, active }) {
  const list = get('saved-repository');
  list.replaceChildren(...folders.map(folder => new Option(folder, folder, false, folder === active)));
  get('sign-in').hidden = true;
  get('repository-picker').hidden = false;
}

async function switchRepository(folder, form) {
  if (updating || get('refresh').disabled) return;
  updating = true;
  updateCommitButton();
  const button = form.querySelector('button');
  button.disabled = true;
  announce('Opening repository…');
  try {
    const result = await api('repositories', 'POST', { folder });
    closeDiff(false);
    renderRepositories(result);
    render(result.changeStatus);
    get('source-control').hidden = false;
    form.reset();
    get('saved-repository').value = result.active;
    for (const toggle of document.querySelectorAll('.group-toggle[aria-expanded="false"]')) toggle.click();
    get('repository-picker').open = false;
    get('repository-picker').querySelector('summary').focus({ preventScroll: true });
    announce('Opened ' + result.changeStatus.repo);
  } catch (error) {
    announce(error.message);
  } finally {
    button.disabled = false;
    updating = false;
    updateCommitButton();
  }
}

for (const toggle of document.querySelectorAll('.group-toggle')) {
  toggle.addEventListener('click', () => {
    const list = get(toggle.getAttribute('aria-controls'));
    list.hidden = !list.hidden;
    toggle.setAttribute('aria-expanded', String(!list.hidden));
  });
}

get('refresh').addEventListener('click', refresh);
get('repository-form').addEventListener('submit', event => {
  event.preventDefault();
  switchRepository(get('saved-repository').value, event.currentTarget);
});
get('add-repository').addEventListener('submit', event => {
  event.preventDefault();
  switchRepository(get('repository-folder').value.trim(), event.currentTarget);
});
get('commit-message').addEventListener('input', event => {
  if (activeFolder) localStorage.setItem('gitbind-draft:' + activeFolder, event.target.value);
  updateCommitButton();
});
get('commit-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = get('commit-message');
  const message = input.value.trim();
  if (updating || !stagedCount || !message) return;
  updating = true;
  updateCommitButton();
  input.readOnly = true;
  get('source-control').setAttribute('aria-busy', 'true');
  announce('Committing staged changes…');
  try {
    const { changeStatus } = await api('commit', 'POST', { message });
    input.value = '';
    localStorage.removeItem('gitbind-draft:' + activeFolder);
    closeDiff(false);
    if (changeStatus) render(changeStatus);
    else stagedCount = 0;
    announce(changeStatus ? 'Commit created.' : 'Commit created. Refresh to see the updated changes.');
  } catch (error) {
    announce(error.message);
  } finally {
    input.readOnly = false;
    updating = false;
    updateCommitButton();
    get('source-control').removeAttribute('aria-busy');
    if (!get('source-control').hidden) input.focus();
  }
});
get('close').addEventListener('click', () => closeDiff());
get('apply').addEventListener('click', () => {
  if (selected?.entry) updateFile(selected.entry, selected.side, get('apply'));
});
get('pairing-form').addEventListener('submit', event => {
  event.preventDefault();
  const value = get('access').value.trim();
  const candidate = value.includes('#') ? value.split('#').at(-1) : value;
  if (!/^[a-f0-9]{48}$/.test(candidate)) {
    announce('Paste the full setup link from the GitBind terminal.');
    return;
  }
  token = candidate;
  localStorage.setItem('gitbind-token', token);
  refresh();
});
refresh();

const devVersion = document.querySelector('meta[name="gitbind-dev"]')?.content;
if (devVersion) {
  const checkForUpdates = async () => {
    try {
      const response = await fetch('/dev/version', { signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        const { version } = await response.json();
        if (version !== devVersion && !updating) {
          location.reload();
          return;
        }
      }
    } catch {
      // The dev server or a file may be briefly unavailable during an edit.
    }
    setTimeout(checkForUpdates, 1000);
  };
  setTimeout(checkForUpdates, 1000);
}
