(() => {
  'use strict';

  const CFG = window.IMPOSTER_CONFIG || {};
  const API = String(CFG.supabaseUrl || '').replace(/\/+$/, '') + '/rest/v1/rpc/';
  const POLL_MS = 1200;

  const $app = document.getElementById('app');
  const $overlay = document.getElementById('overlay');
  const $modal = document.getElementById('modal');
  const $toast = document.getElementById('toast');

  const ROLE = {
    civilian: { name: 'Dân thường', cls: 'civ' },
    spy: { name: 'Gián điệp', cls: 'spy' },
    white: { name: 'Mũ trắng', cls: 'white' }
  };

  const CATEGORIES = [
    ['all', 'Tất cả chủ đề'],
    ['food', 'Ăn uống'],
    ['animal', 'Động vật'],
    ['object', 'Đồ vật'],
    ['place', 'Địa điểm'],
    ['job', 'Nghề nghiệp'],
    ['fun', 'Giải trí & đời sống']
  ];

  const ERR = {
    NETWORK: 'Mất kết nối mạng. Thử lại nhé.',
    ROOM_NOT_FOUND: 'Không tìm thấy phòng này. Kiểm tra lại mã phòng nhé.',
    NOT_IN_ROOM: 'Bạn không còn ở trong phòng này.',
    GAME_STARTED: 'Phòng đang chơi dở. Chờ ván này xong rồi vào lại nhé.',
    ROOM_FULL: 'Phòng đã đủ 30 người.',
    NAME_TAKEN: 'Tên này có người dùng rồi, chọn tên khác nhé.',
    NAME_REQUIRED: 'Nhập tên của bạn trước đã.',
    HOST_ONLY: 'Chỉ chủ phòng mới làm được việc này.',
    NOT_IN_LOBBY: 'Ván đang diễn ra, chưa đổi được.',
    NOT_ENOUGH_PLAYERS: 'Cần ít nhất 3 người chơi.',
    BAD_ROLE_COUNTS: 'Số vai chưa hợp lệ. Cần ít nhất 1 gián điệp hoặc mũ trắng, và dân thường không ít hơn phe còn lại.',
    CUSTOM_WORDS_REQUIRED: 'Nhập đủ hai từ khác nhau trước khi bắt đầu.',
    NO_WORDS: 'Chủ đề này chưa có từ nào.',
    NOT_PLAYING: 'Ván chơi đã kết thúc.',
    PENDING_GUESS: 'Chờ mũ trắng đoán xong đã.',
    BAD_TARGET: 'Người này đã bị loại rồi.',
    NOT_YOUR_GUESS: 'Chưa tới lượt bạn đoán.',
    GUESS_REQUIRED: 'Nhập từ bạn đoán.',
    NO_PENDING_GUESS: 'Không có lượt đoán nào đang chờ.'
  };

  const OUT_LINES = [
    'Bay màu rồi nha! Ngồi im hóng kịch thôi.',
    'Hết cứu. Giờ bạn là ma, cấm nhắc bài!',
    'Tạm biệt cuộc chơi, xin chào bỏng ngô.',
    'Out trình rồi. Kiếp sau diễn sâu hơn nhé.',
    'Bạn đã lên bảng phong thần. Xuống ghế ngồi xem thôi.',
    'Game là dễ, mà bạn thì… thôi ngồi nghỉ đi.'
  ];

  // ───────────────────────── tiện ích ─────────────────────────

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } },
    set(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* bỏ qua */ } },
    del(key) { try { localStorage.removeItem(key); } catch (e) { /* bỏ qua */ } }
  };

  function hash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return h;
  }

  async function rpc(fn, args) {
    let res;
    try {
      res = await fetch(API + fn, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: CFG.supabaseKey,
          Authorization: 'Bearer ' + CFG.supabaseKey
        },
        body: JSON.stringify(args || {})
      });
    } catch (e) {
      const err = new Error('NETWORK');
      err.code = 'NETWORK';
      throw err;
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { /* không phải JSON */ }
    if (!res.ok) {
      const code = (data && data.message) || 'HTTP_' + res.status;
      const err = new Error(code);
      err.code = code;
      throw err;
    }
    return data;
  }

  const errText = (e) => ERR[e && e.code] || 'Có lỗi xảy ra. Thử lại nhé.';

  let toastTimer = null;
  function toast(msg) {
    $toast.innerHTML = `<div class="toast">${esc(msg)}</div>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $toast.innerHTML = ''; }, 3200);
  }

  // ───────────────────────── trạng thái ─────────────────────────

  let session = null;        // { code, pid, token }
  let state = null;          // trạng thái phòng từ server
  let stateJson = '';
  let reqSeq = 0;
  let appliedSeq = 0;
  let polling = false;
  let offline = false;

  const ui = {
    tab: 'create',
    joinCode: '',
    formError: '',
    busy: false,
    showQr: false,
    wordShown: false,
    peek: false,
    seenSeq: null,
    seenGame: null,
    queue: [],
    overlayTimer: null,
    modalOk: null
  };

  const roomUrl = (code) => location.origin + location.pathname + '?room=' + code;

  function setSession(s) {
    session = s;
    if (s) {
      store.set('imp:session:' + s.code, { pid: s.pid, token: s.token });
      store.set('imp:last', s.code);
      history.replaceState(null, '', '?room=' + s.code);
    }
  }

  function leaveLocal(message) {
    if (session) {
      store.del('imp:session:' + session.code);
      store.del('imp:last');
    }
    session = null;
    state = null;
    stateJson = '';
    ui.queue = [];
    ui.seenSeq = null;
    ui.seenGame = null;
    ui.wordShown = false;
    ui.peek = false;
    ui.showQr = false;
    ui.formError = '';
    closeOverlay(true);
    closeModal();
    history.replaceState(null, '', location.pathname);
    render();
    if (message) toast(message);
  }

  const authArgs = () => ({ p_code: session.code, p_pid: session.pid, p_token: session.token });

  async function refresh() {
    if (!session) return;
    const seq = ++reqSeq;
    const forCode = session.code;
    try {
      const data = await rpc('imp_state', authArgs());
      if (!session || session.code !== forCode || seq < appliedSeq) return;
      appliedSeq = seq;
      const wasOffline = offline;
      offline = false;
      const json = JSON.stringify(data);
      if (json !== stateJson || wasOffline) {
        stateJson = json;
        state = data;
        trackEvents();
        render();
      }
    } catch (e) {
      if (!session || session.code !== forCode) return;
      if (e.code === 'ROOM_NOT_FOUND') return leaveLocal('Phòng đã đóng.');
      if (e.code === 'NOT_IN_ROOM') return leaveLocal('Bạn đã được mời ra khỏi phòng.');
      if (!offline) {
        offline = true;
        render();
      }
    }
  }

  async function tick() {
    if (polling || !session || document.hidden) return;
    polling = true;
    try { await refresh(); } finally { polling = false; }
  }
  setInterval(tick, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

  // Gọi một thao tác rồi tải lại trạng thái ngay.
  async function act(fn, extra, opts) {
    if (ui.busy) return false;
    ui.busy = true;
    try {
      await rpc(fn, Object.assign(authArgs(), extra || {}));
      await refresh();
      return true;
    } catch (e) {
      if (!(opts && opts.silent)) toast(errText(e));
      await refresh();
      return false;
    } finally {
      ui.busy = false;
    }
  }

  // ───────────────────────── sự kiện lật bài ─────────────────────────

  function trackEvents() {
    const events = state.events || [];
    const game = state.room.game_no;
    if (ui.seenGame !== game) {
      const key = 'imp:seen:' + state.room.code + ':' + game;
      let seen = null;
      try { seen = sessionStorage.getItem(key); } catch (e) { /* bỏ qua */ }
      // Lần đầu mở app giữa ván: không phát lại các lượt lật cũ.
      ui.seenSeq = seen != null ? Number(seen) : (ui.seenGame === null ? events.length : 0);
      ui.seenGame = game;
      ui.wordShown = false;
      ui.peek = false;
    }
    const fresh = events.filter((ev) => ev.seq > ui.seenSeq);
    if (fresh.length) {
      ui.seenSeq = events[events.length - 1].seq;
      try { sessionStorage.setItem('imp:seen:' + state.room.code + ':' + game, String(ui.seenSeq)); } catch (e) { /* bỏ qua */ }
      ui.queue.push(...fresh);
      if (!$overlay.firstChild) nextOverlay();
    }
  }

  function nextOverlay() {
    clearTimeout(ui.overlayTimer);
    const ev = ui.queue.shift();
    if (!ev) { $overlay.innerHTML = ''; return; }
    $overlay.innerHTML = ev.type === 'elim' ? elimOverlay(ev) : guessOverlay(ev);
    ui.overlayTimer = setTimeout(nextOverlay, ev.type === 'elim' ? 4600 : 3800);
  }

  function closeOverlay(all) {
    clearTimeout(ui.overlayTimer);
    if (all) { ui.queue = []; $overlay.innerHTML = ''; return; }
    nextOverlay();
  }

  function elimOverlay(ev) {
    const role = ROLE[ev.role];
    const mine = session && ev.player_id === session.pid;
    const tail = {
      spy: 'Bắt được rồi!',
      civilian: 'Oan quá, loại nhầm người rồi!',
      white: 'Mũ trắng lộ diện!'
    }[ev.role];
    return `
      <div class="ov" data-action="ov-dismiss" role="dialog" aria-label="Lật bài">
        <div class="ov-inner">
          <p class="ov-name">${esc(mine ? 'Bạn' : ev.name)}</p>
          <p class="ov-sub">bị loại. Lật bài xem là ai…</p>
          <div class="reveal">
            <div class="reveal-card">
              <div class="reveal-face reveal-back">?</div>
              <div class="reveal-face reveal-front role-${role.cls}">${role.name}</div>
            </div>
          </div>
          <p class="ov-tail">${tail}</p>
          <p class="ov-hint">Chạm để đóng</p>
        </div>
      </div>`;
  }

  function guessOverlay(ev) {
    const body = ev.guess == null
      ? `<p class="ov-sub">không đoán từ khoá.</p>`
      : `<p class="ov-sub">đoán từ của dân thường là</p><p class="ov-guess">“${esc(ev.guess)}”</p>`;
    const verdict = ev.correct
      ? `<p class="ov-verdict ok">Chính xác! Mũ trắng lật kèo.</p>`
      : `<p class="ov-verdict no">${ev.guess == null ? 'Coi như đoán sai.' : 'Sai rồi!'}</p>`;
    return `
      <div class="ov" data-action="ov-dismiss" role="dialog" aria-label="Mũ trắng đoán từ">
        <div class="ov-inner">
          <p class="ov-name">${esc(ev.name)}</p>
          ${body}
          ${verdict}
          <p class="ov-hint">Chạm để đóng</p>
        </div>
      </div>`;
  }

  // ───────────────────────── hộp xác nhận ─────────────────────────

  function confirmBox(title, text, okLabel, onOk, danger) {
    ui.modalOk = onOk;
    $modal.innerHTML = `
      <div class="modal-wrap" data-action="modal-cancel">
        <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title">
          <h2 id="modal-title">${esc(title)}</h2>
          <p>${esc(text)}</p>
          <div class="modal-actions">
            <button class="btn" data-action="modal-cancel">Thôi</button>
            <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="modal-ok">${esc(okLabel)}</button>
          </div>
        </div>
      </div>`;
    const ok = $modal.querySelector('[data-action="modal-ok"]');
    if (ok) ok.focus();
  }

  function closeModal() {
    ui.modalOk = null;
    $modal.innerHTML = '';
  }

  // ───────────────────────── giao diện ─────────────────────────

  function render() {
    // giữ lại nội dung đang gõ và vị trí con trỏ qua mỗi lần vẽ lại
    const kept = {};
    $app.querySelectorAll('[data-keep]').forEach((el) => { kept[el.id] = el.value; });
    const active = document.activeElement;
    const focusId = active && $app.contains(active) ? active.id : null;
    let sel = null;
    if (focusId && active.setSelectionRange) {
      try { sel = [active.selectionStart, active.selectionEnd]; } catch (e) { sel = null; }
    }

    $app.innerHTML = view();

    Object.keys(kept).forEach((id) => {
      const el = document.getElementById(id);
      if (el && el.hasAttribute('data-keep')) el.value = kept[id];
    });
    if (focusId) {
      const el = document.getElementById(focusId);
      if (el) {
        el.focus();
        if (sel && el.setSelectionRange) {
          try { el.setSelectionRange(sel[0], sel[1]); } catch (e) { /* bỏ qua */ }
        }
      }
    }
  }

  function view() {
    if (!CFG.supabaseUrl || !CFG.supabaseKey) return setupView();
    if (!session) return homeView();
    if (!state) return `<div class="loading"><div class="spinner"></div><p>Đang vào phòng…</p></div>`;
    const banner = offline ? `<div class="offline">Mất kết nối, đang thử lại…</div>` : '';
    const phase = state.room.phase;
    return banner + (phase === 'lobby' ? lobbyView() : phase === 'playing' ? gameView() : endView());
  }

  function setupView() {
    return `
      <section class="panel">
        <h2>Chưa cấu hình máy chủ</h2>
        <p>Điền <code>supabaseUrl</code> và <code>supabaseKey</code> trong <code>js/config.js</code> rồi tải lại trang. Xem hướng dẫn trong README.</p>
      </section>`;
  }

  // ── trang chủ
  function homeView() {
    const savedName = store.get('imp:name') || '';
    const join = ui.tab === 'join';
    const err = ui.formError ? `<p class="form-error" role="alert">${esc(ui.formError)}</p>` : '';
    return `
      <header class="hero">
        <div class="fan" aria-hidden="true">
          <span class="fan-card fan-civ"></span>
          <span class="fan-card fan-spy">?</span>
          <span class="fan-card fan-white"></span>
        </div>
        <h1>Ai là<br>gián điệp?</h1>
        <p class="hero-sub">Mỗi người một từ khoá bí mật. Vài người cầm từ khác, có người chẳng có từ nào. Tả khéo, nghe kỹ, rồi bỏ phiếu loại kẻ đang diễn.</p>
      </header>

      <section class="panel">
        <div class="tabs" role="tablist">
          <button role="tab" aria-selected="${!join}" class="tab ${join ? '' : 'is-on'}" data-action="tab" data-tab="create">Tạo phòng</button>
          <button role="tab" aria-selected="${join}" class="tab ${join ? 'is-on' : ''}" data-action="tab" data-tab="join">Vào phòng</button>
        </div>
        <form data-form="${join ? 'join' : 'create'}" novalidate>
          ${join ? `
          <label class="field">
            <span>Mã phòng</span>
            <input id="f-code" data-keep class="input input-code" name="code" value="${esc(ui.joinCode)}" maxlength="5" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCDE">
          </label>` : ''}
          <label class="field">
            <span>Tên của bạn</span>
            <input id="f-name" data-keep class="input" name="name" value="${esc(savedName)}" maxlength="20" autocomplete="nickname" placeholder="Ví dụ: Minh">
          </label>
          ${err}
          <button class="btn btn-primary btn-block" type="submit">${join ? 'Vào phòng' : 'Tạo phòng mới'}</button>
        </form>
      </section>

      ${rulesBlock(false)}`;
  }

  function rulesBlock(open) {
    return `
      <details class="rules" ${open ? 'open' : ''}>
        <summary>Luật chơi</summary>
        <ol>
          <li><span>Chủ phòng tạo phòng, gửi link cho mọi người vào và chọn số gián điệp, số mũ trắng.</span></li>
          <li><span>Khi bắt đầu, mỗi người nhận một từ khoá. <b>Dân thường</b> chung một từ, <b>gián điệp</b> chung một từ khác gần nghĩa. Không ai biết mình thuộc phe nào.</span></li>
          <li><span><b>Mũ trắng</b> không có từ nào và biết điều đó, phải nghe mọi người để diễn theo.</span></li>
          <li><span>Lần lượt theo thứ tự trên màn hình, mỗi người nói một gợi ý về từ của mình. Đừng nói lộ quá.</span></li>
          <li><span>Hết vòng thì cả nhóm bỏ phiếu. Chủ phòng lật bài người bị loại, cả phòng chỉ thấy vai trò chứ không thấy từ.</span></li>
          <li><span>Mũ trắng bị loại được đoán từ của dân thường một lần, đoán trúng là thắng luôn.</span></li>
          <li><span>Dân thường thắng khi loại hết gián điệp và mũ trắng. Phe còn lại thắng khi chỉ còn 1 dân thường.</span></li>
        </ol>
      </details>`;
  }

  // ── phòng chờ
  function contestants() {
    const r = state.room;
    return state.players.filter((p) => !p.is_host || r.host_plays);
  }

  function suggest(n) {
    const whites = n >= 5 ? 1 : 0;
    const spies = Math.max(1, Math.floor(n / 3) - whites);
    return { spies, whites };
  }

  function startProblem() {
    const r = state.room;
    const n = contestants().length;
    const civ = n - r.spies - r.whites;
    if (n < 3) return `Cần ít nhất 3 người chơi, hiện có ${n}.`;
    if (r.spies + r.whites < 1) return 'Cần ít nhất 1 gián điệp hoặc 1 mũ trắng.';
    if (civ < 2) return 'Phải còn ít nhất 2 dân thường. Giảm bớt gián điệp hoặc mũ trắng.';
    if (civ < r.spies + r.whites) return 'Dân thường đang ít hơn phe gián điệp. Giảm bớt gián điệp hoặc mũ trắng.';
    return '';
  }

  function shareBlock() {
    const url = roomUrl(state.room.code);
    let qr = '';
    if (ui.showQr && window.qrcode) {
      try {
        const q = window.qrcode(0, 'M');
        q.addData(url);
        q.make();
        qr = `<div class="qr">${q.createSvgTag({ cellSize: 6, margin: 2, scalable: true })}</div>`;
      } catch (e) { qr = ''; }
    }
    return `
      <section class="panel share">
        <p class="share-label">Mã phòng</p>
        <p class="share-code">${esc(state.room.code)}</p>
        <p class="share-url">${esc(url.replace(/^https?:\/\//, ''))}</p>
        <div class="row">
          <button class="btn btn-primary" data-action="copy">Sao chép link</button>
          ${navigator.share ? `<button class="btn" data-action="share">Chia sẻ</button>` : ''}
          <button class="btn" data-action="toggle-qr" aria-expanded="${ui.showQr}">${ui.showQr ? 'Ẩn mã QR' : 'Mã QR'}</button>
        </div>
        ${qr}
      </section>`;
  }

  function lobbyView() {
    const r = state.room;
    const me = state.me;
    const list = state.players.map((p) => {
      const tags = [];
      if (p.is_host) tags.push(`<span class="tag tag-host">${r.host_plays ? 'Chủ phòng' : 'Quản trò'}</span>`);
      if (p.id === me.id) tags.push(`<span class="tag">Bạn</span>`);
      if (!p.online) tags.push(`<span class="tag tag-off">Mất kết nối</span>`);
      const kick = me.is_host && !p.is_host
        ? `<button class="icon-btn" data-action="kick" data-id="${p.id}" data-name="${esc(p.name)}" aria-label="Mời ${esc(p.name)} ra khỏi phòng">✕</button>`
        : '';
      return `<li class="player"><span class="player-main"><span class="player-name">${esc(p.name)}</span>${tags.join('')}</span>${kick}</li>`;
    }).join('');

    return `
      ${topBar()}
      ${shareBlock()}
      <section class="panel">
        <h2>Người trong phòng <span class="count">${state.players.length}</span></h2>
        <ul class="players">${list}</ul>
      </section>
      ${me.is_host ? hostSettings() : guestSettings()}
      ${rulesBlock(false)}`;
  }

  function topBar() {
    const r = state.room;
    const me = state.me;
    const label = r.phase === 'lobby' ? 'Phòng chờ' : 'Ván ' + r.game_no;
    const canLeave = me.is_host || r.phase === 'lobby';
    return `
      <div class="topbar">
        <div class="topbar-id"><span class="topbar-code">${esc(r.code)}</span><span class="topbar-phase">${label}</span></div>
        ${canLeave ? `<button class="btn btn-small" data-action="leave">${me.is_host ? 'Đóng phòng' : 'Rời phòng'}</button>` : ''}
      </div>`;
  }

  function stepper(key, label, hint, value, cls) {
    return `
      <div class="setting">
        <div class="setting-text"><span class="setting-label"><i class="dot dot-${cls}"></i>${label}</span><span class="setting-hint">${hint}</span></div>
        <div class="stepper">
          <button class="step" data-action="step" data-key="${key}" data-delta="-1" aria-label="Giảm ${label}" ${value <= 0 ? 'disabled' : ''}>−</button>
          <output aria-label="${label}">${value}</output>
          <button class="step" data-action="step" data-key="${key}" data-delta="1" aria-label="Tăng ${label}" ${value >= 10 ? 'disabled' : ''}>+</button>
        </div>
      </div>`;
  }

  function toggle(key, label, hint, on) {
    return `
      <div class="setting">
        <div class="setting-text"><span class="setting-label">${label}</span><span class="setting-hint">${hint}</span></div>
        <button class="switch ${on ? 'is-on' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-action="toggle" data-key="${key}"><i></i></button>
      </div>`;
  }

  function hostSettings() {
    const r = state.room;
    const n = contestants().length;
    const civ = n - r.spies - r.whites;
    const problem = startProblem();
    const s = suggest(n);
    const showSuggest = n >= 3 && (s.spies !== r.spies || s.whites !== r.whites);
    const custom = state.custom;
    const customOn = !r.host_plays && r.word_source === 'custom';

    const wordSettings = customOn ? `
        <form class="custom" data-form="custom" novalidate>
          <label class="field"><span>Từ thứ nhất</span>
            <input id="f-ca" data-keep class="input" maxlength="40" value="${esc(custom ? custom.a : '')}" placeholder="Ví dụ: Phở"></label>
          <label class="field"><span>Từ thứ hai</span>
            <input id="f-cb" data-keep class="input" maxlength="40" value="${esc(custom ? custom.b : '')}" placeholder="Ví dụ: Bún bò"></label>
          <p class="setting-hint">App tự chọn ngẫu nhiên từ nào cho dân thường, từ nào cho gián điệp.</p>
          <button class="btn btn-small" type="submit">Lưu cặp từ</button>
        </form>` : `
        <div class="setting">
          <div class="setting-text"><span class="setting-label">Ngôn ngữ từ khoá</span></div>
          <div class="seg">
            <button class="${r.lang === 'vi' ? 'is-on' : ''}" aria-pressed="${r.lang === 'vi'}" data-action="set" data-key="lang" data-value="vi">Tiếng Việt</button>
            <button class="${r.lang === 'en' ? 'is-on' : ''}" aria-pressed="${r.lang === 'en'}" data-action="set" data-key="lang" data-value="en">English</button>
          </div>
        </div>
        <div class="setting">
          <label class="setting-text" for="f-cat"><span class="setting-label">Chủ đề</span></label>
          <select id="f-cat" class="input select" data-change="category">
            ${CATEGORIES.map(([v, t]) => `<option value="${v}" ${r.category === v ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>`;

    return `
      <section class="panel">
        <h2>Chia vai</h2>
        ${stepper('spies', 'Gián điệp', 'Cầm từ khác với dân thường', r.spies, 'spy')}
        ${stepper('whites', 'Mũ trắng', 'Không có từ nào', r.whites, 'white')}
        <div class="setting">
          <div class="setting-text"><span class="setting-label"><i class="dot dot-civ"></i>Dân thường</span><span class="setting-hint">Những người còn lại</span></div>
          <output class="civ-count ${civ < 2 ? 'is-bad' : ''}">${Math.max(civ, 0)}</output>
        </div>
        ${showSuggest ? `<p class="suggest">Gợi ý cho ${n} người: ${s.spies} gián điệp, ${s.whites} mũ trắng. <button class="link" data-action="apply-suggest">Dùng gợi ý</button></p>` : ''}
      </section>

      <section class="panel">
        <h2>Từ khoá</h2>
        ${toggle('host_plays', 'Chủ phòng cùng chơi', 'Tắt đi nếu bạn chỉ làm quản trò: bạn không nhận từ và được xem hết bài.', r.host_plays)}
        ${!r.host_plays ? `
        <div class="setting">
          <div class="setting-text"><span class="setting-label">Nguồn từ</span></div>
          <div class="seg">
            <button class="${!customOn ? 'is-on' : ''}" aria-pressed="${!customOn}" data-action="set" data-key="word_source" data-value="random">Ngẫu nhiên</button>
            <button class="${customOn ? 'is-on' : ''}" aria-pressed="${customOn}" data-action="set" data-key="word_source" data-value="custom">Tự nhập</button>
          </div>
        </div>` : ''}
        ${wordSettings}
        ${r.whites > 0 ? toggle('white_guess', 'Mũ trắng được đoán từ', 'Khi bị loại, mũ trắng gõ từ của dân thường. Trúng là thắng.', r.white_guess) : ''}
      </section>

      <div class="start">
        ${problem ? `<p class="start-problem">${esc(problem)}</p>` : `<p class="start-ready">${n} người chơi: ${civ} dân thường, ${r.spies} gián điệp, ${r.whites} mũ trắng.</p>`}
        <button class="btn btn-go btn-block" data-action="start" ${problem ? 'disabled' : ''}>Chia bài và bắt đầu</button>
      </div>`;
  }

  function guestSettings() {
    const r = state.room;
    const n = contestants().length;
    const civ = Math.max(n - r.spies - r.whites, 0);
    return `
      <section class="panel">
        <h2>Ván sắp tới</h2>
        <ul class="summary">
          <li><i class="dot dot-civ"></i>${civ} dân thường</li>
          <li><i class="dot dot-spy"></i>${r.spies} gián điệp</li>
          <li><i class="dot dot-white"></i>${r.whites} mũ trắng</li>
        </ul>
        <p class="waiting"><span class="pulse"></span>Chờ chủ phòng bắt đầu…</p>
      </section>`;
  }

  // ── đang chơi
  function ghostSvg() {
    return `
      <svg class="ghost" viewBox="0 0 200 220" aria-hidden="true">
        <ellipse cx="100" cy="24" rx="36" ry="10" fill="none" stroke="#FFCF33" stroke-width="7"/>
        <path d="M40 112C40 66 68 44 100 44s60 22 60 68v82l-20-18-20 18-20-18-20 18-20-18-20 18z" fill="#fff" stroke="#1D1A39" stroke-width="6" stroke-linejoin="round"/>
        <path d="M66 96l18 18m0-18l-18 18M116 96l18 18m0-18l-18 18" stroke="#1D1A39" stroke-width="7" stroke-linecap="round"/>
        <path d="M82 138q18 14 36 0" fill="none" stroke="#1D1A39" stroke-width="6" stroke-linecap="round"/>
        <path d="M98 146q0 22 12 22t10-24" fill="#FF4B5C" stroke="#1D1A39" stroke-width="5" stroke-linejoin="round"/>
        <circle cx="58" cy="126" r="9" fill="#FF4B5C" opacity=".35"/>
        <circle cx="142" cy="126" r="9" fill="#FF4B5C" opacity=".35"/>
      </svg>`;
  }

  function guessForm() {
    return `
      <form class="guess" data-form="guess" novalidate>
        <label class="field"><span>Cơ hội cuối: từ của dân thường là gì?</span>
          <input id="f-guess" data-keep class="input" maxlength="40" autocomplete="off" placeholder="Gõ từ bạn đoán"></label>
        <button class="btn btn-go btn-block" type="submit">Chốt đáp án</button>
        <p class="setting-hint">Chỉ được đoán một lần. Gõ không dấu cũng được.</p>
      </form>`;
  }

  function myCard() {
    const r = state.room;
    const me = state.me;

    if (!me.in_game) {
      return `
        <section class="panel gm">
          <h2>Bạn là quản trò</h2>
          <p>Bạn không nhận từ khoá. Điều khiển vòng nói, cho cả nhóm bỏ phiếu rồi lật bài người bị loại.</p>
          <button class="btn btn-small" data-action="peek" aria-pressed="${ui.peek}">${ui.peek ? 'Giấu bài lại' : 'Xem bài của mọi người'}</button>
          ${ui.peek && state.secret ? `
          <div class="words">
            <div class="word-chip role-civ"><span>Dân thường</span><b>${esc(state.secret.word_civ)}</b></div>
            <div class="word-chip role-spy"><span>Gián điệp</span><b>${esc(state.secret.word_spy)}</b></div>
          </div>` : ''}
        </section>`;
    }

    if (!me.alive) {
      const line = OUT_LINES[hash(me.id + r.game_no) % OUT_LINES.length];
      const role = ROLE[me.role] || ROLE.civilian;
      const guessing = r.pending_guess === me.id;
      return `
        <section class="out">
          ${ghostSvg()}
          <h2>Bạn đã bị loại</h2>
          <p class="out-line">${esc(line)}</p>
          <p class="out-role">Vai của bạn: <span class="badge role-${role.cls}">${role.name}</span></p>
          ${guessing ? guessForm() : ''}
        </section>`;
    }

    if (me.is_white) {
      return `
        <section class="secret secret-white">
          <p class="secret-label">Vai của bạn</p>
          <p class="secret-word">Mũ trắng</p>
          <p class="secret-note">Bạn không có từ khoá. Nghe gợi ý của mọi người rồi diễn như thật.${r.white_guess ? ' Nếu bị loại, bạn được đoán từ của dân thường để thắng ngược.' : ''}</p>
        </section>`;
    }

    return `
      <button class="secret secret-word-card ${ui.wordShown ? 'is-open' : ''}" data-action="flip-word" aria-pressed="${ui.wordShown}" aria-label="${ui.wordShown ? 'Giấu từ khoá' : 'Xem từ khoá'}">
        <span class="secret-inner">
          <span class="secret-face secret-back">
            <span class="secret-q">?</span>
            <span class="secret-tap">Chạm để xem từ khoá</span>
          </span>
          <span class="secret-face secret-front">
            <span class="secret-label">Từ khoá của bạn</span>
            <span class="secret-word">${ui.wordShown ? esc(me.word) : ''}</span>
            <span class="secret-note">Dân thường hay gián điệp? Chính bạn cũng chưa biết. Chạm để giấu.</span>
          </span>
        </span>
      </button>`;
  }

  function gameView() {
    const r = state.room;
    const me = state.me;
    const inGame = state.players.filter((p) => p.in_game);
    const alive = inGame.filter((p) => p.alive);
    const outSpies = inGame.filter((p) => !p.alive && p.role === 'spy').length;
    const outWhites = inGame.filter((p) => !p.alive && p.role === 'white').length;
    const firstAlive = alive[0];
    const pending = r.pending_guess ? state.players.find((p) => p.id === r.pending_guess) : null;
    const peekRoles = ui.peek && state.secret ? state.secret.roles : null;

    const rows = inGame.map((p) => {
      const tags = [];
      if (p.id === me.id) tags.push(`<span class="tag">Bạn</span>`);
      if (p.is_host) tags.push(`<span class="tag tag-host">Chủ phòng</span>`);
      if (p.alive && firstAlive && p.id === firstAlive.id) tags.push(`<span class="tag tag-first">Nói trước</span>`);
      if (p.alive && !p.online) tags.push(`<span class="tag tag-off">Mất kết nối</span>`);
      let right = '';
      if (!p.alive && p.role) {
        right = `<span class="badge role-${ROLE[p.role].cls}">${ROLE[p.role].name}</span>`;
      } else if (p.alive) {
        if (peekRoles && peekRoles[p.id]) {
          tags.unshift(`<span class="badge badge-peek role-${ROLE[peekRoles[p.id]].cls}">${ROLE[peekRoles[p.id]].name}</span>`);
        }
        right = me.is_host
          ? `<button class="btn btn-small btn-danger" data-action="eliminate" data-id="${p.id}" data-name="${esc(p.name)}" ${pending ? 'disabled' : ''}>Lật bài</button>` : '';
      }
      return `
        <li class="player ${p.alive ? '' : 'is-out'}">
          <span class="seat">${p.seat}</span>
          <span class="player-main"><span class="player-name">${esc(p.name)}</span>${tags.join('')}</span>
          <span class="player-right">${right}</span>
        </li>`;
    }).join('');

    let pendingBlock = '';
    if (pending && pending.id !== me.id) {
      pendingBlock = `
        <section class="panel pending">
          <p><span class="pulse"></span><b>${esc(pending.name)}</b> là mũ trắng và đang đoán từ của dân thường…</p>
          ${me.is_host ? `<button class="btn btn-small" data-action="skip-guess">Bỏ qua, tính là đoán sai</button>` : ''}
        </section>`;
    }

    return `
      ${topBar()}
      ${myCard()}
      ${pendingBlock}
      <section class="panel">
        <h2>Thứ tự nói <span class="count">${alive.length} người còn lại</span></h2>
        <ul class="players">${rows}</ul>
        <ul class="summary tally">
          <li><i class="dot dot-spy"></i>Đã loại ${outSpies}/${r.spies} gián điệp</li>
          ${r.whites > 0 ? `<li><i class="dot dot-white"></i>Đã loại ${outWhites}/${r.whites} mũ trắng</li>` : ''}
        </ul>
      </section>
      ${me.is_host ? `
      <div class="start">
        <p class="start-ready">Sau mỗi vòng bỏ phiếu, bấm “Lật bài” ở người bị loại. Cả phòng chỉ thấy vai trò, không thấy từ.</p>
        <button class="btn btn-block" data-action="end-game">Kết thúc ván, lật hết bài</button>
      </div>` : `<p class="foot-note">Chỉ chủ phòng thao tác trong lúc chơi. Màn hình của bạn tự cập nhật.</p>`}`;
  }

  // ── kết thúc
  function endView() {
    const r = state.room;
    const me = state.me;
    const inGame = state.players.filter((p) => p.in_game);
    const win = {
      civilians: { title: 'Dân thường thắng!', sub: 'Đã loại sạch gián điệp và mũ trắng.', cls: 'civ' },
      infiltrators: { title: 'Phe gián điệp thắng!', sub: 'Dân thường chỉ còn lại một người.', cls: 'spy' },
      white: { title: 'Mũ trắng lật kèo!', sub: 'Đoán trúng từ khoá của dân thường.', cls: 'white' },
      none: { title: 'Ván đã kết thúc', sub: 'Chủ phòng dừng ván và lật hết bài.', cls: 'none' }
    }[r.winner || 'none'];

    let mine = '';
    if (me.in_game && r.winner && r.winner !== 'none') {
      const won = (r.winner === 'civilians' && me.role === 'civilian')
        || (r.winner === 'infiltrators' && me.role !== 'civilian')
        || (r.winner === 'white' && me.role === 'white');
      mine = `<p class="result-mine">${won ? 'Bạn ở phe thắng.' : 'Bạn ở phe thua.'}</p>`;
    }

    const group = (role) => {
      const items = inGame.filter((p) => p.role === role).map((p) => `
        <li class="player ${p.alive ? '' : 'is-out'}">
          <span class="player-main"><span class="player-name">${esc(p.name)}</span>${p.id === me.id ? '<span class="tag">Bạn</span>' : ''}${p.alive ? '' : '<span class="tag tag-off">Bị loại</span>'}</span>
        </li>`).join('');
      if (!items) return '';
      return `<h3><span class="badge role-${ROLE[role].cls}">${ROLE[role].name}</span></h3><ul class="players">${items}</ul>`;
    };

    return `
      ${topBar()}
      <section class="result result-${win.cls}">
        <h1>${win.title}</h1>
        <p>${win.sub}</p>
        ${mine}
      </section>
      <section class="panel">
        <h2>Từ khoá ván này</h2>
        <div class="words">
          <div class="word-chip role-civ"><span>Dân thường</span><b>${esc(state.reveal ? state.reveal.word_civ : '')}</b></div>
          <div class="word-chip role-spy"><span>Gián điệp</span><b>${esc(state.reveal ? state.reveal.word_spy : '')}</b></div>
        </div>
      </section>
      <section class="panel">
        <h2>Ai là ai</h2>
        ${group('spy')}${group('white')}${group('civilian')}
      </section>
      ${me.is_host ? `
      <div class="start">
        <button class="btn btn-go btn-block" data-action="new-game">Chơi ván mới</button>
      </div>` : `<p class="waiting waiting-center"><span class="pulse"></span>Chờ chủ phòng mở ván mới…</p>`}`;
  }

  // ───────────────────────── xử lý thao tác ─────────────────────────

  async function updateSettings(patch) {
    if (!state) return;
    Object.assign(state.room, patch);   // phản hồi ngay, server xác nhận sau
    render();
    try {
      await rpc('imp_update_settings', Object.assign(authArgs(), { p_settings: patch }));
    } catch (e) {
      toast(errText(e));
    }
    stateJson = '';
    refresh();
  }

  async function copyLink() {
    const url = roomUrl(state.room.code);
    try {
      await navigator.clipboard.writeText(url);
      toast('Đã sao chép link phòng');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      ta.remove();
      toast(ok ? 'Đã sao chép link phòng' : 'Không sao chép được, hãy chép tay: ' + url);
    }
  }

  const actions = {
    tab(el) { ui.tab = el.dataset.tab; ui.formError = ''; render(); },
    copy: copyLink,
    share() {
      const url = roomUrl(state.room.code);
      navigator.share({ title: 'Ai là gián điệp?', text: 'Vào phòng ' + state.room.code + ' chơi đoán gián điệp nào!', url }).catch(() => {});
    },
    'toggle-qr'() { ui.showQr = !ui.showQr; render(); },
    leave() {
      const host = state.me.is_host;
      confirmBox(
        host ? 'Đóng phòng?' : 'Rời phòng?',
        host ? 'Mọi người sẽ bị đưa ra ngoài và ván chơi kết thúc.' : 'Bạn có thể vào lại bằng link khi phòng còn ở phòng chờ.',
        host ? 'Đóng phòng' : 'Rời phòng',
        async () => {
          try { await rpc('imp_leave', authArgs()); } catch (e) { /* phòng có thể đã đóng */ }
          leaveLocal(host ? 'Đã đóng phòng.' : 'Đã rời phòng.');
        },
        true
      );
    },
    kick(el) {
      const id = el.dataset.id;
      confirmBox('Mời ra khỏi phòng?', el.dataset.name + ' sẽ phải vào lại bằng link.', 'Mời ra', () => act('imp_kick', { p_target: id }), true);
    },
    step(el) {
      const key = el.dataset.key;
      const next = Math.max(0, Math.min(10, state.room[key] + Number(el.dataset.delta)));
      if (next !== state.room[key]) updateSettings({ [key]: next });
    },
    toggle(el) {
      const key = el.dataset.key;
      const patch = { [key]: !state.room[key] };
      if (key === 'host_plays' && patch.host_plays) patch.word_source = 'random';
      updateSettings(patch);
    },
    set(el) { updateSettings({ [el.dataset.key]: el.dataset.value }); },
    'apply-suggest'() { updateSettings(suggest(contestants().length)); },
    async start() {
      const r = state.room;
      if (!r.host_plays && r.word_source === 'custom') {
        const a = document.getElementById('f-ca');
        const b = document.getElementById('f-cb');
        if (a && b) {
          try {
            await rpc('imp_update_settings', Object.assign(authArgs(), { p_settings: { custom_a: a.value, custom_b: b.value } }));
          } catch (e) { return toast(errText(e)); }
        }
      }
      act('imp_start');
    },
    'flip-word'(el) {
      ui.wordShown = !ui.wordShown;
      el.classList.toggle('is-open', ui.wordShown);
      el.setAttribute('aria-pressed', String(ui.wordShown));
      el.setAttribute('aria-label', ui.wordShown ? 'Giấu từ khoá' : 'Xem từ khoá');
      const word = el.querySelector('.secret-front .secret-word');
      if (word) word.textContent = ui.wordShown ? state.me.word : '';
    },
    peek() { ui.peek = !ui.peek; render(); },
    eliminate(el) {
      const id = el.dataset.id;
      confirmBox('Lật bài ' + el.dataset.name + '?', 'Người này bị loại và cả phòng sẽ thấy vai trò. Không hoàn tác được.', 'Lật bài', () => act('imp_eliminate', { p_target: id }), true);
    },
    'skip-guess'() {
      confirmBox('Bỏ qua lượt đoán?', 'Mũ trắng sẽ bị tính là đoán sai và ván tiếp tục.', 'Bỏ qua', () => act('imp_skip_guess'), true);
    },
    'end-game'() {
      confirmBox('Kết thúc ván?', 'Toàn bộ vai trò và hai từ khoá sẽ được lật cho cả phòng xem.', 'Kết thúc ván', () => act('imp_end_game'), true);
    },
    'new-game'() { act('imp_new_game'); },
    'ov-dismiss'() { closeOverlay(false); },
    'modal-cancel'(el, ev) {
      if (el.classList.contains('modal-wrap') && ev.target !== el) return;
      closeModal();
    },
    'modal-ok'() {
      const fn = ui.modalOk;
      closeModal();
      if (fn) fn();
    }
  };

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.action];
    if (fn) fn(el, ev);
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target.closest('[data-change]');
    if (el) updateSettings({ [el.dataset.change]: el.value });
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    if ($modal.firstChild) closeModal();
    else if ($overlay.firstChild) closeOverlay(false);
  });

  const forms = {
    async create() {
      const name = document.getElementById('f-name').value.trim();
      if (!name) { ui.formError = ERR.NAME_REQUIRED; return render(); }
      store.set('imp:name', name);
      await enter(() => rpc('imp_create_room', { p_name: name }));
    },
    async join() {
      const code = document.getElementById('f-code').value.trim().toUpperCase();
      const name = document.getElementById('f-name').value.trim();
      ui.joinCode = code;
      if (!code) { ui.formError = 'Nhập mã phòng gồm 5 chữ cái.'; return render(); }
      if (!name) { ui.formError = ERR.NAME_REQUIRED; return render(); }
      store.set('imp:name', name);
      const saved = store.get('imp:session:' + code);
      if (saved) {
        // đã từng ở phòng này trên máy này: vào lại đúng chỗ cũ
        try {
          await rpc('imp_state', { p_code: code, p_pid: saved.pid, p_token: saved.token });
          ui.formError = '';
          setSession({ code, pid: saved.pid, token: saved.token });
          render();
          return refresh();
        } catch (e) {
          store.del('imp:session:' + code);
        }
      }
      await enter(() => rpc('imp_join_room', { p_code: code, p_name: name }));
    },
    async custom() {
      const a = document.getElementById('f-ca').value.trim();
      const b = document.getElementById('f-cb').value.trim();
      if (!a || !b || a.toLowerCase() === b.toLowerCase()) return toast(ERR.CUSTOM_WORDS_REQUIRED);
      try {
        await rpc('imp_update_settings', Object.assign(authArgs(), { p_settings: { custom_a: a, custom_b: b } }));
        toast('Đã lưu cặp từ');
      } catch (e) { toast(errText(e)); }
      refresh();
    },
    async guess() {
      const input = document.getElementById('f-guess');
      const guess = input.value.trim();
      if (!guess) return toast(ERR.GUESS_REQUIRED);
      confirmBox('Chốt “' + guess + '”?', 'Bạn chỉ được đoán một lần.', 'Chốt đáp án', () => act('imp_guess', { p_guess: guess }));
    }
  };

  async function enter(call) {
    if (ui.busy) return;
    ui.busy = true;
    ui.formError = '';
    try {
      const res = await call();
      setSession({ code: res.code, pid: res.player_id, token: res.token });
      render();
      await refresh();
    } catch (e) {
      ui.formError = errText(e);
      render();
    } finally {
      ui.busy = false;
    }
  }

  document.addEventListener('submit', (ev) => {
    const form = ev.target.closest('[data-form]');
    if (!form) return;
    ev.preventDefault();
    const fn = forms[form.dataset.form];
    if (fn) fn();
  });

  // ───────────────────────── khởi động ─────────────────────────

  function boot() {
    const param = (new URLSearchParams(location.search).get('room') || '').trim().toUpperCase().slice(0, 5);
    const code = param || store.get('imp:last');
    const saved = code ? store.get('imp:session:' + code) : null;
    if (code && saved) {
      setSession({ code, pid: saved.pid, token: saved.token });
    } else if (param) {
      ui.tab = 'join';
      ui.joinCode = param;
    }
    render();
    if (session) refresh();
  }

  boot();
})();
