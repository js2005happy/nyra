// mobile/src/phone-hub-client.ts — 手机端 hub 客户端（第 11 批）。
//
// 注意：这个文件是纯 JS 兼容的 TS（不写类型注解、不 import），由
// mobile/scripts/make-assets.ts 原样内联进启动器页。改了这里要重跑脚本再生成 index.html。
//
// 作用：启动器页里的 WebView 连上家里电脑的中继（ws://电脑:18790），
// 电脑发来的 phone_request（读屏/动作/自检/交接通知）经 Capacitor 插件
// NyraPhone 交给原生无障碍服务做，结果原路回给电脑。
// 默认不连：用户在“手机操作”卡里点“连接操作通道”才连，关了就断；
// 选择记在本机，下次打开页时按上次的选择来。只连用户填过的家里电脑，
// 不连公网、不自动连别的地址。
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var FRAME_MAX = 64 * 1024;

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  function phoneName() { return (lsGet('nyra-phone-name') || '手机').trim() || '手机'; }
  function computerName() { return (lsGet('nyra-computer-name') || '电脑').trim() || '电脑'; }

  function relayUrl() {
    var last = null;
    try { last = JSON.parse(lsGet('nyra-last-gateway') || 'null'); } catch (e) {}
    if (!last || !last.host) return null;
    return 'ws://' + last.host + ':18790';
  }

  function plugin() {
    try {
      var cap = window.Capacitor;
      if (cap && cap.Plugins && cap.Plugins.NyraPhone) return cap.Plugins.NyraPhone;
    } catch (e) {}
    return null;
  }

  var ws = null;
  var connected = false;
  var pending = {};
  var currentHandoverId = null;

  function setLine(text) { var el = $('phoneStatus'); if (el) el.textContent = text; }
  function setRelay(text) { var el = $('phoneRelay'); if (el) el.textContent = text; }

  function refreshStatus() {
    var p = plugin();
    if (!p) { setLine('无障碍服务：未知（插件不可用，在真机 App 里打开才有）'); return; }
    p.getStatus().then(function (st) {
      setLine('无障碍服务：' + (st.service_on ? '开着' : '没开') + '（' + st.model + '，' + st.os + '）');
      if (connected) reportServiceStatus(st.service_on, st.model);
    }).catch(function () { setLine('无障碍服务：问不到（插件报错）'); });
  }

  function sendFrame(frame) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    var raw = JSON.stringify(frame);
    if (raw.length > FRAME_MAX) return false;
    try { ws.send(raw); return true; } catch (e) { return false; }
  }

  function requestId() { return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8); }

  // 手机主动发给电脑的帧（配对确认 / 交接 Done / 服务状态）：等回执，30 秒没回就当没送到。
  function sendPhoneRequest(kind, payload, onReply) {
    if (!connected) { if (onReply) onReply(null); return; }
    var id = requestId();
    pending[id] = onReply || null;
    setTimeout(function () { if (pending[id]) { delete pending[id]; if (onReply) onReply(null); } }, 30000);
    sendFrame({ type: 'phone_request', from: phoneName(), to: computerName(), request_id: id, kind: kind, payload: JSON.stringify(payload) });
  }

  function reportServiceStatus(on, model) {
    sendPhoneRequest('service.status', { accessibility_on: !!on, model: model || '' });
  }

  function reply(frame, ok, result) {
    sendFrame({ type: 'phone_response', from: phoneName(), to: frame.from, request_id: frame.request_id, ok: !!ok, result: String(result) });
  }

  function handlePhoneRequest(frame) {
    var p = plugin();
    var payload = {};
    try { payload = JSON.parse(frame.payload || '{}'); } catch (e) { reply(frame, false, 'payload 不是 JSON'); return; }
    if (frame.kind === 'handover.request') {
      currentHandoverId = payload.handover_id || (payload.resumeCheckpoint || '');
      var detail = payload.detail || '这一步须你自己做';
      var banner = $('handoverBanner');
      var detailEl = $('handoverDetail');
      if (banner && detailEl) { detailEl.textContent = detail; banner.classList.remove('hidden'); }
      reply(frame, true, JSON.stringify({ shown: true }));
      return;
    }
    if (!p) { reply(frame, false, '插件不可用（须在真机 App 里打开）'); return; }
    if (frame.kind === 'screen.read') {
      p.readScreen().then(function (snap) {
        var elements = snap.elements || [];
        if (elements.length > 150) snap.elements = elements.slice(0, 150);
        reply(frame, true, JSON.stringify(snap));
      }).catch(function (err) { reply(frame, false, err && err.message ? err.message : '读屏失败'); });
      return;
    }
    if (frame.kind === 'action.run') {
      var env = payload;
      var intent = env.intent || {};
      if (env.text !== undefined) intent.text = env.text;
      p.runAction({ action: JSON.stringify(intent) }).then(function (res) {
        reply(frame, true, JSON.stringify(res));
      }).catch(function (err) { reply(frame, false, err && err.message ? err.message : '动作失败'); });
      return;
    }
    if (frame.kind === 'selfcheck') {
      p.runSelfcheck().then(function (res) {
        reply(frame, true, JSON.stringify(res));
      }).catch(function (err) { reply(frame, false, err && err.message ? err.message : '自检失败'); });
      return;
    }
    reply(frame, false, '未知的 kind：' + frame.kind);
  }

  function connect() {
    var url = relayUrl();
    if (!url) { setRelay('中继：没填过家里电脑地址（先连一次家里电脑）'); return; }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    setRelay('中继：正在连 ' + url + '…');
    var socket = new WebSocket(url);
    ws = socket;
    socket.onopen = function () {
      sendFrame({ type: 'hello', from: phoneName(), name: phoneName(), kind: 'phone', capabilities: ['phone', 'accessibility', 'selfcheck'] });
    };
    socket.onmessage = function (ev) {
      var frame = null;
      try { frame = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (!frame || typeof frame.type !== 'string') return;
      if (frame.type === 'hello_ok') {
        connected = true;
        setRelay('中继：已连上（对方能看到 ' + phoneName() + '）');
        var btn = $('phoneToggle'); if (btn) btn.textContent = '断开操作通道';
        refreshStatus();
        return;
      }
      if (frame.type === 'phone_response' && frame.request_id && pending[frame.request_id]) {
        var cb = pending[frame.request_id]; delete pending[frame.request_id];
        cb(frame);
        return;
      }
      if (frame.type === 'phone_request' && frame.to === phoneName()) handlePhoneRequest(frame);
    };
    socket.onclose = function () {
      connected = false; ws = null;
      setRelay('中继：没连上');
      var btn = $('phoneToggle'); if (btn) btn.textContent = '连接操作通道';
    };
    socket.onerror = function () { setRelay('中继：连不上（电脑上的中继起了没、是不是同一 Wi-Fi）'); };
  }

  function disconnect() {
    try { if (ws) ws.close(); } catch (e) {}
    ws = null; connected = false;
    setRelay('中继：没连上');
    var btn = $('phoneToggle'); if (btn) btn.textContent = '连接操作通道';
  }

  // 手机操作卡：配对确认、自检、开关、交接 Done。
  function initCard() {
    var nameInput = $('phoneNameInput');
    var compInput = $('computerNameInput');
    if (nameInput) { nameInput.value = phoneName(); nameInput.onchange = function () { lsSet('nyra-phone-name', nameInput.value.trim() || '手机'); }; }
    if (compInput) { compInput.value = computerName(); compInput.onchange = function () { lsSet('nyra-computer-name', compInput.value.trim() || '电脑'); }; }
    var toggle = $('phoneToggle');
    if (toggle) toggle.onclick = function () {
      if (connected) { lsSet('nyra-phone-channel', '0'); disconnect(); }
      else { lsSet('nyra-phone-channel', '1'); connect(); }
    };
    var pairBtn = $('phonePairBtn');
    if (pairBtn) pairBtn.onclick = function () {
      var codeEl = $('phonePairCode');
      var msg = $('phonePairMsg');
      var code = codeEl ? (codeEl.value || '').replace(/\D/g, '').slice(0, 6) : '';
      if (!/^\d{6}$/.test(code)) { if (msg) msg.textContent = '配对码是 6 位数字（电脑上跑 nyra phone pair 会显示）。'; return; }
      if (!connected) { if (msg) msg.textContent = '先点“连接操作通道”连上中继，再确认配对码。'; return; }
      var model = '';
      var p = plugin();
      if (p) p.getStatus().then(function (st) { model = st.model || ''; }).catch(function () {});
      sendPhoneRequest('pair.confirm', { code: code, model: model }, function (res) {
        if (!res) { if (msg) msg.textContent = '30 秒没等到电脑回执（中继断了？重连再试）。'; return; }
        if (msg) msg.textContent = res.ok ? '已配对：电脑认出这台手机了。下一步去开无障碍服务。' : ('配对没成：' + (res.result || '码不对或已过期，重跑 nyra phone pair 出新码'));
      });
    };
    var scBtn = $('phoneSelfcheckBtn');
    if (scBtn) scBtn.onclick = function () {
      var msg = $('phoneSelfcheckMsg');
      var p = plugin();
      if (!p) { if (msg) msg.textContent = '自检要真机 App 里的插件，现在不可用。'; return; }
      if (msg) msg.textContent = '自检中（只动自己的测试页和系统设置）…';
      p.runSelfcheck().then(function (res) {
        var bad = (res.items || []).filter(function (i) { return !i.ok; });
        if (msg) msg.textContent = '自检 ' + res.passed + '/' + res.total + ' 项通过' + (bad.length ? '，没过的是：' + bad.map(function (i) { return i.id; }).join('、') : '，全过了');
      }).catch(function (err) { if (msg) msg.textContent = '自检失败：' + (err && err.message ? err.message : '插件报错'); });
    };
    var doneBtn = $('handoverDoneBtn');
    if (doneBtn) doneBtn.onclick = function () {
      if (!currentHandoverId) return;
      sendPhoneRequest('handover.done', { handover_id: currentHandoverId });
      var banner = $('handoverBanner'); if (banner) banner.classList.add('hidden');
      currentHandoverId = null;
    };
    refreshStatus();
    if (lsGet('nyra-phone-channel') === '1') connect();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCard);
  else initCard();
})();
