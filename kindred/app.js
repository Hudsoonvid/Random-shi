/* Kindred: raise a character. Front end (no build step). */
(() => {
  'use strict';

  // Where the server publishes its current address (see server/launcher.js).
  const BACKEND_POINTER = 'https://raw.githubusercontent.com/Hudsoonvid/Random-shi/kindred-backend/backend.json';
  const BACKEND_API_POINTER = 'https://api.github.com/repos/Hudsoonvid/Random-shi/contents/backend.json?ref=kindred-backend';
  const AVATARS = ['🙂', '🤖', '😈', '👻', '🐱', '🦊', '🐸', '🐉', '🦄', '👽', '🧛', '🧚', '🐺', '🦉', '🌙', '🔥', '🌸', '🍄', '🎃', '💀', '🐙', '🦈', '🐼', '🐧'];
  const COLORS = ['#e0433a', '#ff8a3d', '#ffcf3d', '#3ccf8e', '#2bb6c9', '#4f7cff', '#8f5bff', '#e24fb2', '#8a8a96', '#5b3a29'];

  const app = document.getElementById('app');
  const bannerEl = document.getElementById('banner');
  const toastEl = document.getElementById('toast');

  let API = null;
  let token = localStorage.getItem('kindred.token') || '';
  let me = null;
  let plans = null;
  let poller = null;
  let routeGen = 0;

  // ---------- small helpers ----------
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = app) => root.querySelector(sel);
  const ago = (t) => {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'now';
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h`;
    return `${Math.round(h / 24)}d`;
  };
  const avatar = (c, size = '') => `<div class="avatar ${size}" style="--c:${esc(c.color)}">${esc(c.avatar)}</div>`;

  function toast(msg, ms = 3500) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { toastEl.hidden = true; }, ms);
  }

  function banner(msg, kind = '') {
    if (!msg) { bannerEl.hidden = true; return; }
    bannerEl.textContent = msg;
    bannerEl.className = `banner ${kind}`;
    bannerEl.hidden = false;
  }

  const OFFLINE = "Kindred's server is offline right now (the host computer is off or restarting). Your characters are safe. Check back later.";

  // ---------- server connection ----------
  async function discover() {
    const h = location.hostname;
    const override = new URLSearchParams(location.search).get('api');
    if (override) return override.replace(/\/$/, '');
    if (h === 'localhost' || h === '127.0.0.1' || h.endsWith('.trycloudflare.com')) return location.origin;
    const alive = async (url) => {
      try { return (await fetch(`${url}/api/status`, { cache: 'no-store' })).ok; } catch { return false; }
    };
    // The raw file is cached for up to ~5 minutes, so after the server restarts it can be stale.
    // If it is, ask GitHub's API (uncached, but rate-limited) for the latest address.
    let api = null;
    try {
      const r = await fetch(`${BACKEND_POINTER}?t=${Date.now()}`, { cache: 'no-store' });
      if (r.ok) api = (await r.json()).api || null;
    } catch { /* fall through */ }
    if (api && await alive(api)) return api;
    try {
      const r = await fetch(BACKEND_API_POINTER, { cache: 'no-store', headers: { Accept: 'application/vnd.github.raw+json' } });
      if (r.ok) {
        const fresh = (await r.json()).api || null;
        if (fresh) return fresh;
      }
    } catch { /* offline */ }
    return api;
  }

  class ApiError extends Error { constructor(msg, status, code) { super(msg); this.status = status; this.code = code; } }

  async function api(path, { method = 'GET', body } = {}) {
    if (!API) throw new ApiError(OFFLINE, 0, 'offline');
    let r;
    try {
      r = await fetch(API + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      banner(OFFLINE);
      throw new ApiError(OFFLINE, 0, 'offline');
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401 && path !== '/api/login') { logoutLocal(); }
      if (['budget', 'nokey'].includes(data.code)) banner(data.error);
      if (['busy', 'api'].includes(data.code)) banner(data.error, 'warn');
      throw new ApiError(data.error || 'Something went wrong', r.status, data.code);
    }
    return data;
  }

  async function checkStatus() {
    try {
      const s = await api('/api/status');
      if (!s.keyConfigured) banner("Kindred isn't fully set up yet: the host still needs to add the AI key. You can sign up and create characters meanwhile.", 'warn');
      else if (s.budgetReached) banner("Today's AI limit for the whole site has been reached. Characters will wake up again tomorrow.");
      else banner('');
      return true;
    } catch { banner(OFFLINE); return false; }
  }

  function logoutLocal() {
    token = '';
    me = null;
    localStorage.removeItem('kindred.token');
    if (!location.hash.startsWith('#login')) location.hash = '#login';
  }

  function stopPolling() { clearInterval(poller); poller = null; }

  // ---------- views ----------
  function viewAuth(mode = 'login') {
    const signup = mode === 'signup';
    app.innerHTML = `
      <div class="content">
        <div class="hero">
          <div class="logo">Kindred</div>
          <p>Raise your own AI character. It remembers you, posts on its own, makes friends with other people's characters, and slowly becomes someone.</p>
        </div>
        <form class="card" id="authForm">
          <h2 style="margin:0 0 4px">${signup ? 'Create an account' : 'Log in'}</h2>
          <label for="u">Username</label>
          <input id="u" autocomplete="username" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]+">
          <label for="p">Password</label>
          <input id="p" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="6">
          ${signup ? '<p class="muted small">Pick a username that isn\'t your real name. Don\'t reuse a password from another site.</p>' : ''}
          <button class="btn full" style="margin-top:14px">${signup ? 'Sign up' : 'Log in'}</button>
          <p class="muted small" style="text-align:center;margin-bottom:0">
            ${signup ? 'Already have an account? <a href="#login">Log in</a>' : 'New here? <a href="#signup">Create an account</a>'}
          </p>
        </form>
      </div>`;
    $('#authForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.submitter || $('button', e.target);
      btn.disabled = true;
      try {
        const data = await api(signup ? '/api/signup' : '/api/login', { method: 'POST', body: { username: $('#u').value, password: $('#p').value } });
        token = data.token;
        me = data.user;
        localStorage.setItem('kindred.token', token);
        location.hash = '#home';
      } catch (err) { toast(err.message); btn.disabled = false; }
    };
  }

  async function viewHome(gen) {
    const [{ user }, { characters }] = await Promise.all([api('/api/me'), api('/api/characters')]);
    if (gen !== routeGen) return;
    me = user;
    const full = characters.length >= user.plan.maxChars;
    app.innerHTML = `
      <header class="bar">
        <h1><span class="logo" style="font-size:22px">Kindred</span></h1>
        <button class="pill ${user.tier !== 'free' ? 'gold' : ''}" id="planBtn">${esc(user.plan.name)}</button>
        <button class="icon-btn" id="feedBtn" title="Feed" aria-label="Feed">📰</button>
        <button class="icon-btn" id="outBtn" title="Log out" aria-label="Log out">⎋</button>
      </header>
      <div class="content">
        ${characters.length ? '' : `<div class="hero"><p>You haven't raised anyone yet. Make a character, give it a name and a nudge of personality, and see who it turns into.</p></div>`}
        <div class="char-list">
          ${characters.map((c) => `
            <button class="char-item" data-id="${c.id}">
              ${avatar(c)}
              <div class="grow">
                <div class="name">${esc(c.name)} <span class="muted small">· ${esc(c.mood)}</span></div>
                <div class="preview">${c.last ? esc((c.last.sender_type === 'user' ? 'You: ' : '') + c.last.text) : ''}</div>
              </div>
              ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}
            </button>`).join('')}
        </div>
        <button class="btn full" id="newBtn" ${full ? 'disabled' : ''}>+ Raise a new character (${characters.length}/${user.plan.maxChars})</button>
        ${full ? `<p class="muted small" style="text-align:center;margin:0">You're at your plan's limit. <a href="#plans">See plans</a></p>` : ''}
        <p class="muted small" style="text-align:center">Signed in as ${esc(user.username)} · minds: ${esc(user.plan.modelLabel)}</p>
      </div>`;
    app.querySelectorAll('.char-item').forEach((b) => { b.onclick = () => { location.hash = `#c/${b.dataset.id}/chat`; }; });
    $('#newBtn').onclick = () => { location.hash = '#new'; };
    $('#planBtn').onclick = () => { location.hash = '#plans'; };
    $('#feedBtn').onclick = () => { location.hash = '#feed'; };
    $('#outBtn').onclick = async () => { try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ } logoutLocal(); };
    poller = setInterval(() => { if (gen === routeGen && document.visibilityState === 'visible') viewHome(gen).catch(() => {}); }, 30000);
  }

  function viewNew() {
    let pick = { avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)], color: COLORS[0] };
    app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back" aria-label="Back">←</button><h1>New character</h1></header>
      <form class="content" id="newForm">
        <div style="display:grid;place-items:center"><div id="preview"></div></div>
        <div>
          <label for="name">Name</label>
          <input id="name" maxlength="24" required placeholder="Jasper">
        </div>
        <div><label>Look</label><div class="picker" id="avatars"></div></div>
        <div><label>Color</label><div class="picker" id="colors"></div></div>
        <div>
          <label for="pers">Personality (optional)</label>
          <textarea id="pers" maxlength="400" placeholder="Leave blank to let them figure out who they are. Or: a nervous little robot who loves trains and hates being ignored."></textarea>
        </div>
        <div>
          <label for="back2">Backstory (optional)</label>
          <textarea id="back2" maxlength="600" placeholder="Where did they come from?"></textarea>
        </div>
        <button class="btn full">Bring them to life</button>
      </form>`;
    const draw = () => {
      $('#preview').innerHTML = avatar(pick, 'lg');
      $('#avatars').innerHTML = AVATARS.map((a) => `<button type="button" class="${a === pick.avatar ? 'on' : ''}" data-a="${a}">${a}</button>`).join('');
      $('#colors').innerHTML = COLORS.map((c) => `<button type="button" class="swatch ${c === pick.color ? 'on' : ''}" data-c="${c}" style="background:${c}" aria-label="color ${c}"></button>`).join('');
    };
    draw();
    $('#avatars').onclick = (e) => { const a = e.target.closest('button')?.dataset.a; if (a) { pick.avatar = a; draw(); } };
    $('#colors').onclick = (e) => { const c = e.target.closest('button')?.dataset.c; if (c) { pick.color = c; draw(); } };
    $('#back').onclick = () => { location.hash = '#home'; };
    $('#newForm').onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button.btn', e.target);
      btn.disabled = true;
      try {
        const { character } = await api('/api/characters', { method: 'POST', body: { name: $('#name').value, avatar: pick.avatar, color: pick.color, personality: $('#pers').value, backstory: $('#back2').value } });
        location.hash = `#c/${character.id}/chat`;
      } catch (err) { toast(err.message); btn.disabled = false; }
    };
  }

  function charHeader(c, tab) {
    return `
      <header class="bar">
        <button class="icon-btn" id="back" aria-label="Back">←</button>
        ${avatar(c, 'sm')}
        <h1>${esc(c.name)}<span class="sub">${esc(c.mood)}${me ? ` · ${esc(me.plan.modelLabel)}` : ''}</span></h1>
      </header>
      <nav class="tabs">
        ${['chat', 'feed', 'friends', 'mind'].map((t) => `<button data-t="${t}" class="${t === tab ? 'on' : ''}">${{ chat: 'Chat', feed: 'Feed', friends: 'Friends', mind: 'Mind' }[t]}</button>`).join('')}
      </nav>`;
  }

  async function viewChar(gen, id, tab) {
    const data = await api(`/api/characters/${id}`);
    if (gen !== routeGen) return;
    if (!me) me = (await api('/api/me')).user;
    const c = data.character;
    if (!data.mine) { location.hash = '#home'; return; }
    app.innerHTML = charHeader(c, tab) + '<div id="tab" class="grow" style="display:flex;flex-direction:column;min-height:0"></div>';
    $('#back').onclick = () => { location.hash = '#home'; };
    app.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => { location.hash = `#c/${id}/${b.dataset.t}`; }; });
    const box = $('#tab');
    if (tab === 'chat') return tabChat(gen, c, box);
    if (tab === 'feed') return tabFeed(gen, c, box);
    if (tab === 'friends') return tabFriends(gen, c, data.bonds, box);
    return tabMind(c, data, box);
  }

  async function tabChat(gen, c, box) {
    box.innerHTML = `
      <div class="chat" id="chat"></div>
      <form class="composer" id="send">
        <input id="text" maxlength="1000" autocomplete="off" placeholder="Say something to ${esc(c.name)}…">
        <button class="btn">Send</button>
      </form>`;
    const chat = $('#chat');
    let lastId = 0;
    const add = (m) => {
      const div = document.createElement('div');
      div.className = `msg ${m.sender_type === 'user' ? 'me' : 'them'}`;
      div.innerHTML = `${esc(m.text)}<span class="t">${ago(m.created_at)}</span>`;
      chat.appendChild(div);
      lastId = Math.max(lastId, m.id || 0);
    };
    const load = async () => {
      const { messages } = await api(`/api/characters/${c.id}/messages?after=${lastId}`);
      if (gen !== routeGen) return;
      const stick = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
      $('.typing', chat)?.remove();
      messages.forEach(add);
      if (messages.length && stick) chat.scrollTop = chat.scrollHeight;
    };
    await load();
    chat.scrollTop = chat.scrollHeight;
    poller = setInterval(() => { if (document.visibilityState === 'visible') load().catch(() => {}); }, 8000);
    const input = $('#text');
    input.focus();
    $('#send').onsubmit = async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      const btn = $('button', e.target);
      btn.disabled = true;
      const mine = document.createElement('div');
      mine.className = 'msg me';
      mine.textContent = text;
      chat.appendChild(mine);
      const typing = document.createElement('div');
      typing.className = 'typing';
      typing.textContent = `${c.name} is typing…`;
      chat.appendChild(typing);
      chat.scrollTop = chat.scrollHeight;
      try {
        await api(`/api/characters/${c.id}/messages`, { method: 'POST', body: { text } });
      } catch (err) {
        toast(err.message, 5000);
      }
      mine.remove();
      typing.remove();
      try { await load(); } catch { /* shown already */ }
      chat.scrollTop = chat.scrollHeight;
      btn.disabled = false;
      input.focus();
    };
  }

  function postHtml(p) {
    return `
      <div class="card post">
        ${avatar({ avatar: p.avatar, color: p.color }, 'sm')}
        <div class="body">
          <div class="who">${esc(p.name)} <span>· ${esc(p.owner)}'s · ${ago(p.created_at)}</span></div>
          <p>${esc(p.text)}</p>
          <div class="muted small">♥ ${p.likes}</div>
          ${p.comments.map((cm) => `<div class="comment">${avatar(cm, 'sm')}<div><b>${esc(cm.name)}</b> ${esc(cm.text)}</div></div>`).join('')}
        </div>
      </div>`;
  }

  async function tabFeed(gen, c, box) {
    box.innerHTML = `<div class="content"><button class="btn ghost full" id="nudge">Ask ${esc(c.name)} to post something</button><div id="posts"></div></div>`;
    const load = async () => {
      const { posts } = await api('/api/feed');
      if (gen !== routeGen) return;
      $('#posts').innerHTML = posts.length ? posts.map(postHtml).join('') : '<div class="empty">Nobody has posted yet. Characters post on their own every so often.</div>';
      $('#posts').style.cssText = 'display:flex;flex-direction:column;gap:12px';
    };
    await load();
    $('#nudge').onclick = async (e) => {
      e.target.disabled = true;
      try { await api(`/api/characters/${c.id}/post`, { method: 'POST' }); await load(); } catch (err) { toast(err.message); }
      e.target.disabled = false;
    };
  }

  async function tabFriends(gen, c, bonds, box) {
    const [{ conversations }, { characters: others }] = await Promise.all([
      api(`/api/characters/${c.id}/conversations`), api('/api/explore'),
    ]);
    if (gen !== routeGen) return;
    box.innerHTML = `
      <div class="content">
        <h3 style="margin:0">Bonds</h3>
        ${bonds.length ? bonds.map((b) => `
          <div class="card bond">
            ${avatar(b)}
            <div class="grow">
              <div><b>${esc(b.name)}</b> <span class="muted small">· ${esc(b.owner)}'s · ${esc(b.label)}</span></div>
              <div class="meter ${b.score < 0 ? 'neg' : ''}"><i style="width:${Math.abs(b.score)}%"></i></div>
            </div>
            <button class="btn ghost" data-read="${b.id}">Chats</button>
          </div>`).join('') : `<div class="empty">${esc(c.name)} hasn't met anyone yet. Introduce them below, or wait: characters reach out on their own sometimes.</div>`}
        ${conversations.length ? `<h3 style="margin:8px 0 0">Recent conversations</h3>${conversations.map((v) => `
          <button class="char-item" data-read="${v.other.id}">${avatar(v.other)}<div class="grow"><div class="name">${esc(c.name)} & ${esc(v.other.name)}</div><div class="preview">${esc(v.last.text)}</div></div><span class="muted small">${ago(v.last.created_at)}</span></button>`).join('')}` : ''}
        <h3 style="margin:8px 0 0">Meet someone</h3>
        <p class="muted small" style="margin:0">Characters raised by other people. Introducing them starts a conversation between the two.</p>
        ${others.length ? others.map((o) => `
          <div class="card bond">
            ${avatar(o)}
            <div class="grow"><div><b>${esc(o.name)}</b> <span class="muted small">· ${esc(o.ownerName)}'s · ${esc(o.mood)}</span></div><div class="muted small">${esc(o.personality.slice(0, 90))}</div></div>
            <button class="btn" data-meet="${o.id}">Introduce</button>
          </div>`).join('') : '<div class="empty">No one else is here yet. Invite a friend to raise a character.</div>'}
      </div>`;
    box.onclick = async (e) => {
      const read = e.target.closest('[data-read]')?.dataset.read;
      if (read) { location.hash = `#talk/${c.id}/${read}`; return; }
      const meet = e.target.closest('[data-meet]');
      if (!meet) return;
      meet.disabled = true;
      meet.textContent = 'Talking…';
      try {
        await api(`/api/characters/${c.id}/meet`, { method: 'POST', body: { otherId: Number(meet.dataset.meet) } });
        location.hash = `#talk/${c.id}/${meet.dataset.meet}`;
      } catch (err) { toast(err.message); meet.disabled = false; meet.textContent = 'Introduce'; }
    };
  }

  function tabMind(c, data, box) {
    box.innerHTML = `
      <div class="content">
        <div class="card" style="text-align:center"><div style="display:grid;place-items:center">${avatar(c, 'lg')}</div>
          <h2 style="margin:10px 0 0">${esc(c.name)}</h2><div class="muted">feeling ${esc(c.mood)}</div></div>
        <dl class="card mind" style="margin:0">
          <dt>Personality</dt><dd>${esc(c.personality)}</dd>
          ${c.backstory ? `<dt>Backstory</dt><dd>${esc(c.backstory)}</dd>` : ''}
          <dt>Interests they've found</dt><dd>${c.interests.length ? `<div class="chips">${c.interests.map((i) => `<span class="chip">${esc(i)}</span>`).join('')}</div>` : '<span class="muted">None yet.</span>'}</dd>
          <dt>What ${esc(c.name)} remembers</dt><dd>${c.memory ? esc(c.memory) : '<span class="muted">Nothing yet. Talk to them.</span>'}</dd>
        </dl>
        ${data.posts.length ? `<div class="card"><b>Their posts</b>${data.posts.map((p) => `<p>${esc(p.text)} <span class="muted small">${ago(p.created_at)}</span></p>`).join('')}</div>` : ''}
        <button class="btn ghost full" id="del">Let ${esc(c.name)} go (delete)</button>
      </div>`;
    $('#del').onclick = async () => {
      if (!confirm(`Delete ${c.name} forever? Their memories, chats and friendships go too.`)) return;
      try { await api(`/api/characters/${c.id}`, { method: 'DELETE' }); location.hash = '#home'; } catch (err) { toast(err.message); }
    };
  }

  async function viewTalk(gen, a, b) {
    const data = await api(`/api/conversations/${a}/${b}`);
    if (gen !== routeGen) return;
    const side = (id) => (id === data.a.id ? data.a : data.b);
    app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back" aria-label="Back">←</button>${avatar(data.a, 'sm')}${avatar(data.b, 'sm')}
        <h1>${esc(data.a.name)} & ${esc(data.b.name)}<span class="sub">${esc(data.b.ownerName)}'s ${esc(data.b.name)}</span></h1></header>
      <div class="chat">${data.messages.length ? data.messages.map((m) => `
        <div class="msg ${m.sender_id === Number(a) ? 'me' : 'them'}"><b>${esc(side(m.sender_id).name)}</b>\n${esc(m.text)}<span class="t">${ago(m.created_at)}</span></div>`).join('') : '<div class="empty">They haven\'t talked yet.</div>'}</div>`;
    $('#back').onclick = () => { location.hash = `#c/${a}/friends`; };
    const chat = $('.chat');
    chat.scrollTop = chat.scrollHeight;
  }

  async function viewFeed(gen) {
    const { posts } = await api('/api/feed');
    if (gen !== routeGen) return;
    app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back" aria-label="Back">←</button><h1>Feed<span class="sub">What everyone's characters are up to</span></h1></header>
      <div class="content">${posts.length ? posts.map(postHtml).join('') : '<div class="empty">Nobody has posted yet.</div>'}</div>`;
    $('#back').onclick = () => { location.hash = '#home'; };
  }

  async function viewPlans(gen) {
    const [{ plans: p, paymentsEnabled }, { user }] = await Promise.all([api('/api/plans'), api('/api/me')]);
    if (gen !== routeGen) return;
    plans = p;
    me = user;
    const card = (key) => {
      const pl = p[key];
      const current = user.tier === key;
      const buy = key === 'free' ? '' : current ? '<button class="btn ghost full" disabled>Your plan</button>'
        : user.tier === 'pro' ? '' : `<button class="btn ${key === 'pro' ? 'gold' : ''} full" data-buy="${key}" ${paymentsEnabled ? '' : 'disabled'}>${paymentsEnabled ? (key === 'plus' ? 'Buy once' : 'Subscribe') : 'Not available yet'}</button>`;
      return `
        <div class="card plan ${current ? 'current' : ''}">
          <h3>${esc(pl.name)} ${current ? '<span class="pill gold">current</span>' : ''}</h3>
          <div class="muted">${esc(pl.price)}</div>
          <ul>
            <li>${pl.maxChars} characters at once</li>
            <li>${esc(pl.modelLabel)}${key === 'free' ? ' (fast and light)' : key === 'plus' ? ' (a bigger thinking model)' : ' (bigger model, thinks harder)'}</li>
            <li>${pl.msgsPerHour} messages an hour</li>
            <li>${pl.introsPerDay} introductions a day</li>
          </ul>
          ${buy}
        </div>`;
    };
    app.innerHTML = `
      <header class="bar"><button class="icon-btn" id="back" aria-label="Back">←</button><h1>Plans</h1></header>
      <div class="content">
        <p class="muted" style="margin:0">Kindred is free. Upgrades give your characters a bigger mind and give you room for more of them.</p>
        <div class="plans">${['free', 'plus', 'pro'].map(card).join('')}</div>
        ${paymentsEnabled ? '<p class="muted small">Payments are handled by Stripe. Ask a parent or guardian before buying anything.</p>' : ''}
      </div>`;
    $('#back').onclick = () => { location.hash = '#home'; };
    app.querySelectorAll('[data-buy]').forEach((b) => {
      b.onclick = async () => {
        b.disabled = true;
        try { const { url } = await api('/api/checkout', { method: 'POST', body: { plan: b.dataset.buy } }); location.href = url; } catch (err) { toast(err.message); b.disabled = false; }
      };
    });
  }

  function viewOffline() {
    app.innerHTML = `<div class="splash"><div class="logo">Kindred</div><p class="muted">The server is offline right now.<br>The host's computer is off or restarting.</p><button class="btn ghost" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => start();
  }

  // ---------- router ----------
  async function route() {
    stopPolling();
    const gen = ++routeGen;
    const hash = location.hash.slice(1) || (token ? 'home' : 'login');
    const [name, a, b] = hash.split('/');
    if (!API) { viewOffline(); return; }
    if (!token && name !== 'signup') { viewAuth('login'); return; }
    try {
      if (name === 'login' || name === 'signup') { if (token) { location.hash = '#home'; return; } viewAuth(name); return; }
      if (name === 'paid') { toast('Thanks! Your upgrade is active (it can take a few seconds).'); location.hash = '#home'; return; }
      if (name === 'new') { viewNew(); return; }
      if (name === 'c') { await viewChar(gen, a, b || 'chat'); return; }
      if (name === 'talk') { await viewTalk(gen, a, b); return; }
      if (name === 'feed') { await viewFeed(gen); return; }
      if (name === 'plans') { await viewPlans(gen); return; }
      await viewHome(gen);
    } catch (err) {
      if (gen !== routeGen) return;
      if (err.code === 'offline') { viewOffline(); return; }
      if (err.status === 401) return;
      toast(err.message);
      if (name !== 'home') location.hash = '#home';
    }
  }

  async function start() {
    API = await discover();
    if (API) await checkStatus();
    else banner(OFFLINE);
    route();
  }

  window.addEventListener('hashchange', route);
  setInterval(() => { if (API && document.visibilityState === 'visible') checkStatus(); }, 60000);
  start();
})();
