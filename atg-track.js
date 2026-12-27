/* ===== ATG 广告来源采集 + Google Ads 转化（全站共用）=====
 * 覆盖页面：index.html + 17 个线路页（每页都引用本文件）
 * 做四件事：
 *   1) 落地时抓 gclid / gbraid / wbraid（分开存 + 类型）/ utm_* / document.referrer
 *      存 localStorage（保留 90 天，Google 离线转化收 90 天内的点击），下单时带给 /order。
 *   2) 广告访客生成 5 位参考码，登记「码→点击编号」到后端 /wa-ref；
 *      登记成功后 WhatsApp 开场白带 (Ref XXXXX)，客人发来后能换回点击编号。
 *      —— 登记没成功（接口未上线/失败）就不带码，绝不会出现「带码但码丢了」。
 *   3) 下单成功时触发一次 Google Ads 转化（占位符没填 = 什么都不加载）。
 * 所有 localStorage 读写都包 try/catch，任何异常都不影响页面正常使用。
 */
(function () {
  'use strict';

  var KEY = 'atg_traffic';
  var DAYS = 90;
  var MAXLEN = 200;

  /* ===== Google Ads 转化配置 =====
   * AW_ID：Google Ads 转化 ID（账号 976-584-5664，转化动作「Website Booking」）
   * LABEL：转化操作标签
   * 两行没填成真实值之前，第 2 部分代码完全不加载（不请求 gtag.js、不发任何网络请求）。
   */
  var GOOGLE_ADS_ID = 'AW-18602323761';
  var GOOGLE_ADS_CONVERSION_LABEL = 'YbC7CKq928EdELHeo6ZF';
  /* 点击转化动作（Google Ads 后台建的两个转化动作） */
  var GOOGLE_ADS_WHATSAPP_LABEL = 'CVhcCLy25MYdELHeo6ZF';   // 「WhatsApp Click」
  var GOOGLE_ADS_PHONE_LABEL = 'V55DCL-25MYdELHeo6ZF';      // 「Phone Click」

  /* ---------- 工具：只留安全字符，限制长度 ---------- */
  function clean(v) {
    var s = String(v == null ? '' : v);
    s = s.replace(/[^A-Za-z0-9\-_.~:\/?&=%+ ]/g, '');
    if (s.length > MAXLEN) s = s.slice(0, MAXLEN);
    return s;
  }

  function readRec() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || typeof o !== 'object' || !o.ts) return null;
      if (Date.now() - Number(o.ts) > DAYS * 86400000) return null; // 超过 30 天作废
      return o;
    } catch (e) {
      return null;
    }
  }

  function writeRec(o) {
    try {
      localStorage.setItem(KEY, JSON.stringify(o));
    } catch (e) {
      /* 隐私模式/配额满：静默忽略 */
    }
  }

  function param(q, names) {
    for (var i = 0; i < names.length; i++) {
      var v = q.get(names[i]);
      if (v) return v;
    }
    return '';
  }

  /* ---------- 落地即采集 ---------- */
  var rec = null;
  try {
    var q = new URLSearchParams(window.location.search || '');
    var gclid = param(q, ['gclid']);
    var gbraid = param(q, ['gbraid']);
    var wbraid = param(q, ['wbraid']);
    var msclkid = param(q, ['msclkid']);   // 必应广告（Microsoft Ads）点击编号，单独存，绝不进 gclid
    var cidType = gclid ? 'gclid' : (gbraid ? 'gbraid' : (wbraid ? 'wbraid' : ''));
    var us = param(q, ['utm_source']);
    var um = param(q, ['utm_medium']);
    var uc = param(q, ['utm_campaign']);
    var ref = document.referrer || '';

    // 站内跳转（线路页 → /#booking）的 referrer 不算来源
    try {
      if (ref && ref.indexOf(window.location.hostname) !== -1) ref = '';
    } catch (e) { /* ignore */ }

    var hasNew = !!(gclid || gbraid || wbraid || msclkid || us || um || uc);
    var old = readRec();

    if (hasNew) {
      // 本次落地带广告参数 → 覆盖旧记录（新的归因优先）；参考码要重新生成+登记
      rec = {
        ts: Date.now(),
        gclid: clean(gclid),
        gbraid: clean(gbraid),
        wbraid: clean(wbraid),
        msclkid: clean(msclkid),
        click_id_type: cidType,
        utm_source: clean(us),
        utm_medium: clean(um),
        utm_campaign: clean(uc),
        referrer: clean(ref),
        landing: clean(window.location.pathname || ''),
        ref: '',
        ref_ok: false
      };
      writeRec(rec);
    } else if (old) {
      rec = old;
      // 老记录没有 referrer，这次是从外站点进来的 → 补上（不覆盖已有值）
      if (!rec.referrer && ref) {
        rec.referrer = clean(ref);
        writeRec(rec);
      }
    } else if (ref) {
      // 没有任何参数，但来自外站（搜索引擎/其他网站）
      rec = {
        ts: Date.now(),
        gclid: '',
        gbraid: '',
        wbraid: '',
        msclkid: '',
        click_id_type: '',
        utm_source: '',
        utm_medium: '',
        utm_campaign: '',
        referrer: clean(ref),
        landing: clean(window.location.pathname || ''),
        ref: '',
        ref_ok: false
      };
      writeRec(rec);
    }
  } catch (e) {
    rec = null;
  }

  /* ---------- 参考码：广告访客的「码 → 点击编号」登记 ----------
   * 只在登记成功后（后端回 ok）才把 (Ref XXXXX) 放进 WhatsApp 开场白。
   * 后端接口（Worker /wa-ref）没上线时登记失败 → 开场白保持原样（不带码），不会丢码。
   */
  var REF_ENDPOINT = 'https://atg-booking.hugeji520.workers.dev/wa-ref';
  var REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 去掉 0/O/1/I 这类易混字符

  function genRef() {
    var s = '';
    try {
      if (window.crypto && window.crypto.getRandomValues) {
        var buf = new Uint8Array(5);
        window.crypto.getRandomValues(buf);
        for (var i = 0; i < buf.length; i++) s += REF_CHARS.charAt(buf[i] % REF_CHARS.length);
        return s;
      }
    } catch (e) { /* 退回 Math.random */ }
    for (var j = 0; j < 5; j++) s += REF_CHARS.charAt(Math.floor(Math.random() * REF_CHARS.length));
    return s;
  }

  var refWaiters = [];        // 登记结束（成功或失败）时要回调的函数
  var refInFlight = false;    // /wa-ref 请求还在路上

  function refSettled() {
    refInFlight = false;
    var ws = refWaiters;
    refWaiters = [];
    for (var i = 0; i < ws.length; i++) { try { ws[i](); } catch (e) { /* 不影响页面 */ } }
  }

  function onRefSettled(cb) {
    if (!refInFlight) { try { cb(); } catch (e) {} return; }
    refWaiters.push(cb);
  }

  function registerRef(r) {
    try {
      if (!r || !r.click_id_type) return;
      var cid = r[r.click_id_type] || '';
      if (!cid || r.ref_ok) return;
      if (!r.ref) {
        r.ref = genRef();
        r.ref_ok = false;
        writeRec(r);
      }
      var payload = {
        ref: r.ref,
        click_id: cid,
        click_id_type: r.click_id_type,
        ts: r.ts || Date.now(),
        landing: r.landing || ''
      };
      refInFlight = true;
      fetch(REF_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true
      }).then(function (res) { return res.json(); }).then(function (j) {
        if (j && j.ok === true) {
          var cur = readRec();
          if (cur && cur.ref === r.ref) {
            cur.ref_ok = true;
            writeRec(cur);
            applyWaText();   // 登记成功 → 立刻把 (Ref XXXXX) 加进 WhatsApp 开场白
          }
        }
        refSettled();
      }).catch(function () { /* 失败就不带码，下次页面加载再试 */
        refSettled();
      });
    } catch (e) { /* 不影响页面 */ }
  }

  try { registerRef(rec); } catch (e) { /* 不影响页面 */ }

  /* ---------- 给 index.html 下单用：9 个扁平字段 ---------- */
  window.ATGTrack = {
    get: function () {
      try {
        return readRec();
      } catch (e) {
        return null;
      }
    },
    fields: function () {
      var r;
      try {
        r = readRec();
      } catch (e) {
        r = null;
      }
      return {
        gclid: (r && r.gclid) || '',
        gbraid: (r && r.gbraid) || '',
        wbraid: (r && r.wbraid) || '',
        msclkid: (r && r.msclkid) || '',
        utm_source: (r && r.utm_source) || '',
        utm_medium: (r && r.utm_medium) || '',
        utm_campaign: (r && r.utm_campaign) || '',
        referrer: (r && r.referrer) || '',
        landing: (r && r.landing) || ''
      };
    }
  };

  /* ---------- Google Ads 转化：下单成功后调用一次 ---------- */
  var gtagLoaded = false;
  var convFired = {};   // 同一次页面加载内的防重（localStorage 不可用时兜底）

  function adsReady() {
    try {
      if (!/^AW-\d{6,}$/.test(GOOGLE_ADS_ID)) return false;
      if (!GOOGLE_ADS_CONVERSION_LABEL) return false;
      if (GOOGLE_ADS_CONVERSION_LABEL.indexOf('XXXX') !== -1) return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadGtag() {
    if (gtagLoaded) return;
    gtagLoaded = true;
    try {
      window.dataLayer = window.dataLayer || [];
      // 标准内联 gtag 代码已在 <head> 加载（每页都放），这里不再重复加载，
      // 避免 gtag.js 被下载两次 / window.gtag 被队列函数覆盖。
      if (typeof window.gtag === 'function') return;
      window.gtag = function () { window.dataLayer.push(arguments); };
      var s = document.createElement('script');
      s.async = true;
      s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(GOOGLE_ADS_ID);
      document.head.appendChild(s);
      window.gtag('js', new Date());
      window.gtag('config', GOOGLE_ADS_ID);
    } catch (e) {
      /* 加载失败不影响页面 */
    }
  }

  /* 必应广告访客 → 不报任何 Google Ads 转化（订单转化 + WhatsApp/电话点击转化都不报），
   * 免得必应来的单被算进谷歌。谷歌访客和无参数访客的行为完全不变。 */
  function googleConversionAllowed() {
    try { return waLandingSource() !== 'bing'; } catch (e) { return true; }
  }

  window.ATGConversion = {
    /* orderNumber：W 单号（防重复的 transaction_id）；value：订单总价 AUD */
    fire: function (orderNumber, value) {
      try {
        if (!orderNumber) return false;      // 没单号就不算转化（后端未同步）
        if (!googleConversionAllowed()) return false;   // 必应广告来的单不报谷歌转化
        if (!adsReady()) return false;       // 占位符没填 → 什么都不做
        var key = 'atg_conv_' + String(orderNumber);
        if (convFired[key]) return false;            // 同页面内已报过
        convFired[key] = true;
        try {
          if (localStorage.getItem(key)) return false; // 同一单只报一次（跨页面/刷新）
          localStorage.setItem(key, String(Date.now()));
        } catch (e) { /* 隐私模式：靠 convFired 兜底 */ }
        loadGtag();
        var v = Number(value);
        window.gtag('event', 'conversion', {
          send_to: GOOGLE_ADS_ID + '/' + GOOGLE_ADS_CONVERSION_LABEL,
          transaction_id: String(orderNumber),
          value: isNaN(v) ? 0 : v,
          currency: 'AUD'
        });
        return true;
      } catch (e) {
        return false;
      }
    },
    /* 仅测试用：返回当前是否已经填好真实 ID */
    ready: function () { try { return adsReady(); } catch (e) { return false; } }
  };

  /* ---------- 页面加载即加载 gtag.js 并 config（全站每页都要有） ---------- */
  try {
    if (adsReady()) loadGtag();
  } catch (e) { /* 不影响页面 */ }

  /* ---------- WhatsApp 来源开场白（wa.me / api.whatsapp.com 的 text 参数）----------
   * 默认：「Hi, I found you on your website」（HTML 里已写好，无 JS 也生效）
   * 谷歌广告访客 = 进站 URL 带 gclid / gbraid / wbraid，或 utm_source=google 且 utm_medium=cpc
   *       → 改「Hi, I found you on Google Ads」；来源存 sessionStorage，同标签页翻别的页面保持。
   * 必应广告访客 = 进站 URL 带 msclkid → 改「Hi, I found you on Bing Ads」。
   * 最近一次点进来的为准：每次带广告参数的落地都覆盖 sessionStorage 里的来源；
   *   同一条 URL 同时带谷歌和必应参数时，谷歌点击编号优先（gclid/gbraid/wbraid > msclkid）。
   * 只改 text 参数，号码 / 其他参数不动。
   */
  var WA_SRC_KEY = 'atg_wa_src';
  var WA_TEXT_WEB = 'Hi, I found you on your website';
  var WA_TEXT_ADS = 'Hi, I found you on Google Ads';
  var WA_TEXT_BING = 'Hi, I found you on Bing Ads';

  function waLandingSource() {
    try {
      var q = new URLSearchParams(window.location.search || '');
      var g = param(q, ['gclid', 'gbraid', 'wbraid']);
      var ms = param(q, ['msclkid']);
      var us = (param(q, ['utm_source']) || '').toLowerCase();
      var um = (param(q, ['utm_medium']) || '').toLowerCase();
      var now = '';
      if (g || (us === 'google' && um === 'cpc')) now = 'google';
      else if (ms) now = 'bing';
      if (now) {
        sessionStorage.setItem(WA_SRC_KEY, now);   // 新的点击覆盖旧的（最近一次为准）
        return now;
      }
      var old = sessionStorage.getItem(WA_SRC_KEY);
      if (old === 'google' || old === 'bing') return old;   // 这次没带广告参数 → 沿用本标签页上次的
    } catch (e) { /* 隐私模式等异常 → 用默认开场白 */ }
    return 'website';
  }

  function waTextNow() {
    var src = waLandingSource();
    if (src === 'bing') return WA_TEXT_BING;
    if (src !== 'google') return WA_TEXT_WEB;
    try {
      var r = readRec();
      if (r && r.ref && r.ref_ok) return WA_TEXT_ADS + ' (Ref ' + r.ref + ')';
    } catch (e) { /* ignore */ }
    return WA_TEXT_ADS;
  }

  function waHrefWithText(href) {
    var text = waTextNow();
    var s = String(href).split('#')[0];
    s = s.replace(/([?&])text=[^&]*/g, '');     // 去掉已有 text，避免重复
    if (/[?&]$/.test(s)) s = s.slice(0, -1);
    s = s.replace(/^([^?]*)&/, '$1?');
    return s + (s.indexOf('?') === -1 ? '?' : '&') + 'text=' + encodeURIComponent(text);
  }

  function applyWaText() {
    try {
      var links = document.querySelectorAll('a[href*="api.whatsapp.com"], a[href*="wa.me"]');
      for (var i = 0; i < links.length; i++) {
        var h = links[i].getAttribute('href');
        if (!h) continue;
        var nh = waHrefWithText(h);
        if (nh !== h) links[i].setAttribute('href', nh);
      }
    } catch (e) { /* 不影响页面 */ }
  }

  try {
    applyWaText();   // 本文件 defer 加载：DOM 已解析
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', applyWaText, false);
    }
    window.addEventListener('load', applyWaText, false);
  } catch (e) { /* 不影响页面 */ }

  /* 点击兜底（捕获阶段，先改 href 再跳转）：覆盖之后动态插入的 WhatsApp 链接
   * 2026-12-21 ①：广告访客的 Ref 还在登记中 → 最多等 0.8 秒再跳（等到了就带 Ref，等不到照旧不带）；不卡客人。
   */
  var REF_CLICK_WAIT_MS = 800;

  function waNavigate(url) {
    try {
      var w = window.open(url, '_blank');
      if (w) {
        try { w.opener = null; } catch (e2) { /* ignore */ }
        return;
      }
    } catch (e) { /* 弹窗被拦 → 退回同页跳转 */ }
    try { window.location.href = url; } catch (e3) { /* ignore */ }
  }

  document.addEventListener('click', function (e) {
    try {
      var el = e.target;
      while (el && el !== document) {
        if (el.nodeType === 1 && el.tagName && el.tagName.toLowerCase() === 'a') {
          var h = el.getAttribute('href') || '';
          if (h.indexOf('api.whatsapp.com') !== -1 || h.indexOf('wa.me') !== -1) {
            // Ref 还在登记中：拦一下，最多等 0.8 秒，登记有结果/超时就走
            if (refInFlight && !el.getAttribute('data-atg-ref-wait')) {
              el.setAttribute('data-atg-ref-wait', '1');
              e.preventDefault();
              var link = el;
              var jumped = false;
              var go = function () {
                if (jumped) return;
                jumped = true;
                var cur = link.getAttribute('href') || '';
                var target = waHrefWithText(cur);
                try { link.setAttribute('href', target); } catch (e4) { /* ignore */ }
                waNavigate(target);
              };
              onRefSettled(go);
              setTimeout(go, REF_CLICK_WAIT_MS);
              break;
            }
            el.setAttribute('href', waHrefWithText(h));
          }
          break;
        }
        el = el.parentNode;
      }
    } catch (err) { /* 不影响跳转 */ }
  }, true);

  /* ---------- WhatsApp / 电话 点击转化（document 事件委托）----------
   * 覆盖全站所有页面、包括以后新增的按钮。点 WhatsApp 链接 / 电话链接时各报一次对应转化；
   * 不 gating gclid（有没有都报，是否算广告点击由 Google 判断）；
   * 不 preventDefault，WhatsApp 打开 / 电话拨号照常进行。
   */
  function clickHref(target) {
    var el = target;
    while (el && el !== document) {
      if (el.nodeType === 1 && el.tagName && el.tagName.toLowerCase() === 'a') {
        var h = el.getAttribute('href');
        if (h) return h;
      }
      el = el.parentNode;
    }
    return null;
  }

  function isWhatsAppHref(href) {
    var h = String(href).toLowerCase();
    return h.indexOf('wa.me') !== -1 ||
           h.indexOf('api.whatsapp.com') !== -1 ||
           h.indexOf('whatsapp:') !== -1;
  }

  function isTelHref(href) {
    return /^tel:/i.test(String(href));
  }

  /* 2026-12-21 ②：WhatsApp 点击转化去重 —— 同一浏览器 24 小时内多次点按钮只报一次 */
  var WA_CLICK_KEY = 'atg_wa_click_ts';
  var WA_CLICK_WINDOW_MS = 24 * 3600 * 1000;
  var waClickMem = 0;

  function waClickAlreadySent() {
    var now = Date.now();
    try {
      var last = Number(localStorage.getItem(WA_CLICK_KEY) || 0);
      if (last && now - last < WA_CLICK_WINDOW_MS) return true;
    } catch (e) { /* 隐私模式：用内存兜底 */ }
    return !!(waClickMem && now - waClickMem < WA_CLICK_WINDOW_MS);
  }

  function markWaClickSent() {
    var now = Date.now();
    waClickMem = now;
    try { localStorage.setItem(WA_CLICK_KEY, String(now)); } catch (e) { /* ignore */ }
  }

  function fireClickConversion(label) {
    if (!adsReady()) return;
    if (!googleConversionAllowed()) return;   // 必应广告访客不报谷歌点击转化
    loadGtag();
    try {
      // 点击类转化按 Google Ads 建议带一个固定价值 1.0（动作本身若不计价值，Google 会忽略）
      window.gtag('event', 'conversion', {
        send_to: GOOGLE_ADS_ID + '/' + label,
        value: 1.0,
        currency: 'AUD'
      });
    } catch (e) { /* 上报失败不影响点击跳转 */ }
  }

  document.addEventListener('click', function (e) {
    try {
      var href = clickHref(e.target);
      if (!href) return;
      if (isWhatsAppHref(href)) {
        if (adsReady() && googleConversionAllowed() && !waClickAlreadySent()) {
          markWaClickSent();
          fireClickConversion(GOOGLE_ADS_WHATSAPP_LABEL);
        }
      } else if (isTelHref(href)) {
        fireClickConversion(GOOGLE_ADS_PHONE_LABEL);
      }
      /* 不阻止默认行为：WhatsApp 打开 / 电话拨号照常 */
    } catch (e) { /* 任何异常都不影响页面 */ }
  }, false);
})();
