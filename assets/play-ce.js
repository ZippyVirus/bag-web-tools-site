/* Play CE page: signs approved users in and offers the Windows launcher.
   The launcher builds the CE disc on the user's computer from their original USA disc. */
(function (root) {
  'use strict';
  const LOCAL = /^(localhost|127\.0\.0\.1)$/.test(root.location.hostname);
  const asked = LOCAL ? new URLSearchParams(root.location.search).get('patch') : null;   // for tests on this computer only
  const BASE = asked || 'https://bag2ce-patch.pages.dev/';
  const $ = id => root.document.getElementById(id);
  const MB = n => `${Math.round(n / 1e6).toLocaleString('en-US')} MB`;
  const SIZE = n => n >= 1e6 ? MB(n) : `${Math.max(1, Math.round(n / 1e3)).toLocaleString('en-US')} KB`;
  const LAUNCHER_TRAILER = 113;
  const LAUNCHER_FILE = 'BAG2CE_Launcher.exe', SETUP_FILE = 'BAG2CE_Setup.exe', SIGNIN_FILE = 'BAG2CE_SignIn.bag2ce';
  const TICKET_RE = /^[0-9a-f]{32}\.[0-9a-f]{64}$/;
  const access = root.CeAccess;
  const MESSAGES = {
    network: 'The download stopped. Check your internet connection and try again.',
    password: 'This password is not correct. Check capital letters and try again.',
    nonce: 'That took too long or your computer clock is off. Try again.',
    username: 'This username is not on the list. Play CE is unlocked for only a handful of approved users. If you are one of them, check the spelling.',
    taken: 'This username is already in use on another computer. If that was not you, tell the team.',
    closed: 'This username is not open right now. Ask the team to open it.',
    ip: 'Your access is tied to another internet connection. Ask the team to free your username.',
    device: 'This browser is no longer registered. Enter your username and the password to register it again.',
    session: 'Your sign-in expired. Reload the page and unlock again.',
    blocked: 'Your access has been paused. Contact the team if you think this is a mistake.',
    storage: access.STORAGE_MESSAGE,
    limit: 'You downloaded the launcher many times today. Try again tomorrow.',
    noLauncher: 'The launcher is not ready yet. Tell the team.',
  };
  const AUTH_ERRORS = new Set(['password', 'nonce', 'username', 'taken', 'closed', 'ip', 'device', 'session', 'blocked']);
  const storage = root.ceAccessStorage || access.idbStorage(root.indexedDB);

  // The server checks the password and browser registration; this page only passes them on.
  let password = null, session = null, memberName = null, deviceRecord = null;
  let storageChecked = false, storageError = null;
  let unlocking = false, reloginPending = null;
  let launcher = null, launcherBusy = false;
  const pass = typed => ({ 'X-CE-Password': encodeURIComponent(typed) });
  const auth = () => ({ ...pass(password), 'X-CE-Session': session });

  function status(text, kind) { const el = $('ceStatus'); el.textContent = text; el.className = `check ${kind || ''}`.trim(); }
  function launcherStatus(text, kind) { const el = $('ceLauncherStatus'); el.textContent = text; el.className = `check ${kind || ''}`.trim(); }
  function lockLauncher() {
    launcher = null;
    $('ceLauncherVersion').textContent = '-';
    $('ceLauncherSize').textContent = '-';
    launcherStatus('Unlock above first.');
  }
  function refresh() {
    $('ceUsername').disabled = $('cePassword').disabled = $('ceUnlock').disabled = !!session || unlocking;
    $('ceClaim').hidden = !storageChecked || !!deviceRecord || !!session;
    const launcherOff = !session || !launcher || launcherBusy;
    const hasLink = !!(launcher && launcher.link);
    $('ceLauncher').disabled = launcherOff;
    $('ceLauncherSignIn').hidden = $('ceLauncherSignInFile').hidden = $('ceLauncherSignInStep').hidden = !hasLink;
    $('ceLauncherSignIn').disabled = $('ceLauncherSignInFile').disabled = launcherOff || !hasLink;
  }
  function coded(code) { const e = new Error(MESSAGES[code]); e.code = code; return e; }

  async function dropDevice() {
    const had = !!deviceRecord;
    deviceRecord = null;
    session = null;
    password = null;
    lockLauncher();
    if (had) {
      try { await access.forget(storage); } catch (ignore) { /* best effort */ }
    }
  }

  async function get(name, options) {
    let answer;
    try { answer = await fetch(new URL(name, new URL(BASE, root.location.href)), options); } catch (e) {
      throw coded('network');
    }
    if (answer.status === 401) {
      let word = '';
      try { word = (await answer.text()).trim(); } catch (ignore) { /* default below */ }
      throw coded(AUTH_ERRORS.has(word) ? word : 'network');
    }
    if (answer.status === 429) throw coded('limit');
    if (answer.status === 404) {
      throw coded(name === 'my/launcher' || name.startsWith('my/launcher/') ? 'noLauncher' : 'network');
    }
    if (!answer.ok) throw coded('network');
    return answer;
  }

  async function fetchNonce(typed) {
    const res = await get('nonce', { cache: 'no-store', headers: pass(typed) });
    return (await res.json()).nonce;
  }

  async function postJson(name, typed, body) {
    const res = await get(name, {
      method: 'POST',
      cache: 'no-store',
      headers: { ...pass(typed), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.json();
  }

  async function loginWith(typed, record) {
    const nonce = await fetchNonce(typed);
    const signature = await access.signLogin(record.privateKey, nonce, record.device);
    return postJson('login', typed, { device: record.device, nonce, signature });
  }

  async function relogin(failedSession) {
    if (session && session !== failedSession) return;
    if (!reloginPending) {
      reloginPending = (async () => {
        const res = await loginWith(password, deviceRecord);
        session = res.session;
        if (res.name) memberName = res.name;
      })().finally(() => { reloginPending = null; });
    }
    await reloginPending;
  }

  /* Says what is still missing. */
  function next() {
    if (session) {
      status(`Signed in as ${memberName}. Download the launcher below.`, 'good');
    } else if (storageError) {
      status(MESSAGES[storageError.code] || MESSAGES.storage, 'error');
    } else {
      status(deviceRecord ? 'Enter the password to begin.' : 'Enter your username and the password to begin.');
    }
  }

  const storageCheck = (async () => {
    try {
      deviceRecord = await access.read(storage);
    } catch (e) {
      storageError = e;
    } finally {
      storageChecked = true;
      if (!session) next();
      refresh();
    }
  })();

  async function unlock() {
    if (session || unlocking) return;
    unlocking = true;
    refresh();
    try {
      await storageCheck;
      const typed = $('cePassword').value;
      const username = $('ceUsername').value.trim();
      if (!deviceRecord) {
        if (!username || !typed) {
          status('Enter your username and the password.', 'error');
          return;
        }
      } else if (!typed) {
        return;
      }
      if (storageError) throw storageError;
      let record = deviceRecord;
      if (!record) {
        // Reuse or stage the key pair before calling /register so a retry after a lost answer sends the same key.
        let pending = await access.readPending(storage);
        if (!pending) {
          const pair = await access.generateKeyPair();
          const key = await access.exportPublicKey(pair.publicKey);
          pending = { privateKey: pair.privateKey, key };
          await access.stage(pending, storage);
        }
        const nonce = await fetchNonce(typed);
        const signature = await access.signRegister(pending.privateKey, nonce, username);
        const label = access.browserLabel(root.navigator);
        const reg = await postJson('register', typed, { username, key: pending.key, label, nonce, signature });
        record = { device: reg.device, privateKey: pending.privateKey };
        await access.write(record, storage);
        deviceRecord = record;
        if (root.navigator && root.navigator.storage && typeof root.navigator.storage.persist === 'function') {
          try { Promise.resolve(root.navigator.storage.persist()).catch(() => {}); } catch (ignore) { /* optional */ }
        }
      }
      const logged = await loginWith(typed, record);
      password = typed;
      session = logged.session;
      memberName = logged.name;
      deviceRecord = record;
      next();
      loadLauncher();
    } catch (e) {
      if (e.code === 'device' && deviceRecord) {
        await dropDevice();
      }
      status(MESSAGES[e.code] || MESSAGES.network, 'error');
    } finally {
      unlocking = false;
      refresh();
    }
  }

  async function load() {
    try {
      const pub = await (await get('manifest.json', { cache: 'no-store' })).json();
      if (!pub || typeof pub.date !== 'string' || !pub.date || typeof pub.name !== 'string' || !pub.name) throw coded('network');
      $('ceVersion').textContent = `${pub.date} (${pub.name.replace(/^candidate\//, '')})`;
    } catch (e) {
      $('ceVersion').textContent = '-';
    }
  }

  $('ceUnlock').addEventListener('click', unlock);
  $('ceUsername').addEventListener('keydown', e => { if (e.key === 'Enter') unlock(); });
  $('cePassword').addEventListener('keydown', e => { if (e.key === 'Enter') unlock(); });
  async function loadLauncher() {
    try {
      let res;
      for (let relogins = 0; ; ) {
        const usedSession = session;
        try {
          res = await get('my/launcher', { cache: 'no-store', headers: auth() });
          break;
        } catch (e) {
          if (e.code === 'session' && relogins < 2 && deviceRecord) {
            relogins++;
            await relogin(usedSession);
            continue;
          }
          throw e;
        }
      }
      const info = await res.json();
      if (!session) return;
      if (!info || typeof info.version !== 'string' || !info.version || typeof info.size !== 'number' || !(info.size > 0)) {
        throw coded('network');
      }
      launcher = { version: info.version, size: info.size, file: info.setup ? SETUP_FILE : LAUNCHER_FILE, link: info.link === true };
      // The page describes the setup; without one the member gets the launcher itself.
      if (!info.setup) $('ceLauncherStep').textContent = 'Put the launcher in a folder of its own, for example in Documents, and start it.';
      if (launcher.link) {
        $('ceLauncherPersonal').textContent = 'Your sign-in is personal. Do not share the sign-in file, or a launcher that is signed in.';
        $('ceLauncherWithin').textContent = 'The sign-in works once, within 7 days, on this computer or another one on the same internet connection.';
      }
      $('ceLauncherVersion').textContent = launcher.version;
      $('ceLauncherSize').textContent = SIZE(launcher.size);
      launcherStatus(`Ready for ${memberName}.`);
    } catch (e) {
      if (e.code === 'device') {
        await dropDevice();
        status(MESSAGES.device, 'error');
      } else {
        launcher = null;
        $('ceLauncherVersion').textContent = '-';
        $('ceLauncherSize').textContent = '-';
        launcherStatus(MESSAGES[e.code] || MESSAGES.network, 'error');
      }
    } finally {
      refresh();
    }
  }

  if (typeof root.ceOpenLauncherLink !== 'function') {
    root.ceOpenLauncherLink = url => {
      const a = root.document.createElement('a');
      a.href = url;
      a.click();
    };
  }

  function saveBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = root.document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function readTicket(res) {
    let data;
    try { data = await res.json(); } catch (ignore) { throw coded('network'); }
    if (!data || typeof data.ticket !== 'string' || !TICKET_RE.test(data.ticket)) throw coded('network');
    return data.ticket;
  }

  async function launcherPost(name, busyText, onResponse) {
    if (!session || !launcher || launcherBusy) return;
    launcherBusy = true;
    launcherStatus(busyText);
    refresh();
    try {
      let res;
      for (let relogins = 0; ; ) {
        const usedSession = session;
        try {
          res = await get(name, { method: 'POST', cache: 'no-store', headers: auth() });
          break;
        } catch (e) {
          if (e.code === 'session' && relogins < 2 && deviceRecord) {
            relogins++;
            await relogin(usedSession);
            continue;
          }
          throw e;
        }
      }
      await onResponse(res);
    } catch (e) {
      if (e.code === 'device') {
        await dropDevice();
        status(MESSAGES.device, 'error');
      } else {
        launcherStatus(MESSAGES[e.code] || MESSAGES.network, 'error');
      }
    } finally {
      launcherBusy = false;
      refresh();
    }
  }

  async function downloadLauncher() {
    if (!launcher) return;
    const useLink = launcher.link;
    const expectedSize = useLink ? launcher.size : launcher.size + LAUNCHER_TRAILER;
    const name = launcher.file;
    await launcherPost(useLink ? 'my/launcher/file' : 'my/launcher', 'Downloading the launcher.', async res => {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength !== expectedSize) throw coded('network');
      saveBlob(new Blob([bytes], { type: 'application/octet-stream' }), name);
      launcherStatus(
        useLink
          ? `Downloaded. Start ${name} to install the launcher, then click "Sign in the launcher" here.`
          : `Downloaded. Start ${name}${name === SETUP_FILE ? ' to install the launcher' : ' and choose your disc'}.`,
        'good'
      );
    });
  }

  async function signInLauncher() {
    if (!launcher || !launcher.link) return;
    await launcherPost('my/launcher/ticket', 'Signing in the launcher.', async res => {
      const ticket = await readTicket(res);
      root.ceOpenLauncherLink(`bag2ce://register/${ticket}`);
      launcherStatus('Your browser asks whether to open the launcher. Allow it. Nothing happened? Save the sign-in file.', 'good');
    });
  }

  async function saveSignInFile() {
    if (!launcher || !launcher.link) return;
    await launcherPost('my/launcher/ticket', 'Saving the sign-in file.', async res => {
      const ticket = await readTicket(res);
      const [id, secret] = ticket.split('.');
      saveBlob(new Blob([`BAG2CE-REG1:${id}:${secret}:END`], { type: 'application/octet-stream' }), SIGNIN_FILE);
      launcherStatus('Saved. Open the launcher, click Sign-in file and choose it.', 'good');
    });
  }

  $('ceLauncher').addEventListener('click', downloadLauncher);
  $('ceLauncherSignIn').addEventListener('click', signInLauncher);
  $('ceLauncherSignInFile').addEventListener('click', saveSignInFile);
  // A finished disc from an earlier visit still fills the browser's own storage: free it.
  if (root.navigator && root.navigator.storage && root.navigator.storage.getDirectory) {
    root.navigator.storage.getDirectory().then(dir => dir.removeEntry('bag2ce.zip')).catch(() => { /* none there */ });
  }
  load();
})(window);
