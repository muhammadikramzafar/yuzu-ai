/*! Yuzu AI admin panel | MIT */
/*
 * The owner's panel for a Yuzu backend (spec/admin-api.md). One dependency-free file, no build.
 * Served by the backend at {admin}/admin.js; talks to {admin}/api/. Every string from the API is
 * untrusted: the DOM is built with createElement/textContent only (see h()), never innerHTML.
 */
(function () {
  'use strict';

  /* ==== Pure helpers (exported for node:test) ==== */

  /** Returns the URL if it is an absolute http(s) URL, else null. Used for every link built from data. */
  function safeHref(url) {
    if (typeof url !== 'string') return null;
    var u = url.trim();
    if (!u || u.length > 2048 || /[\u0000- \u007f-\u009f]/.test(u)) return null;
    return /^https?:\/\/[^\/\\]/i.test(u) ? u : null;
  }

  /** http(s) URL with a host, at most `max` chars. */
  function isHttpUrl(s, max) {
    if (typeof s !== 'string' || s.length > (max || 300)) return false;
    return /^https?:\/\/[a-z0-9\[]([a-z0-9.\-:\[\]]*)(?:[\/?#][^\s]*)?$/i.test(s) && !!safeHref(s);
  }

  /** Origin only: http(s)://host[:port], no path. */
  function isOrigin(s) {
    return typeof s === 'string' && /^https?:\/\/[a-z0-9]([a-z0-9\-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9\-]*[a-z0-9])?)*(:\d{1,5})?$/i.test(s);
  }

  /** Lines of a textarea -> trimmed, non-empty items. */
  function lines(text) {
    return String(text == null ? '' : text).split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  /**
   * WhatsApp field: empty, https://wa.me/<digits>, or a phone number with its country code
   * ("+971 50 123 4567" or "00971..."). Returns { ok, value, error }; value is the wa.me link.
   */
  function normalizeWhatsapp(input) {
    var s = String(input == null ? '' : input).trim();
    if (!s) return { ok: true, value: '' };
    var m = /^https:\/\/wa\.me\/(\d{7,15})\/?$/i.exec(s);
    if (m) return { ok: true, value: 'https://wa.me/' + m[1] };
    if (/^(https?:|wa\.me)/i.test(s)) return { ok: false, error: 'Use a link like https://wa.me/971501234567, or just the phone number.' };
    if (!/^(\+|00)?[\d\s\-().]+$/.test(s)) return { ok: false, error: 'Enter a phone number, like +971 50 123 4567.' };
    var intl = /^(\+|00)/.test(s);
    var digits = s.replace(/\D/g, '');
    if (s.indexOf('00') === 0) digits = digits.slice(2);
    if (!intl) return { ok: false, error: 'Add the country code, like +971 50 123 4567.' };
    if (digits.length < 7 || digits.length > 15) return { ok: false, error: 'That number looks too short or too long.' };
    return { ok: true, value: 'https://wa.me/' + digits };
  }

  /** "abcd efgh-jklm" -> "ABCD-EFGH-JKLM" (as typed, up to 12 characters). */
  function formatSetupCode(s) {
    var c = String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    return (c.match(/.{1,4}/g) || []).join('-');
  }
  function isSetupCode(s) {
    return /^[A-Z0-9]{12}$/.test(String(s || '').toUpperCase().replace(/[\s\-]/g, ''));
  }

  /** Error message for a new password, or '' when fine. */
  function passwordError(pw, confirm) {
    if (!pw || pw.length < 10) return 'Use at least 10 characters.';
    if (pw.length > 200) return 'Use at most 200 characters.';
    if (confirm !== undefined && pw !== confirm) return "The two passwords don't match.";
    return '';
  }

  function textLen(v, min, max, what) {
    var s = typeof v === 'string' ? v.trim() : '';
    if (typeof v !== 'string') return 'Enter text.';
    if (s.length < min) return min > 0 ? 'Enter ' + (what || 'this') + '.' : '';
    if (s.length > max) return 'Use at most ' + max + ' characters (now ' + s.length + ').';
    return '';
  }
  function intRange(v, min, max) {
    if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v) return 'Enter a whole number.';
    if (v < min || v > max) return 'Enter a number from ' + min + ' to ' + max + '.';
    return '';
  }

  var INT_RULES = {
    'limits.per_ip_hour': [1, 500], 'limits.per_ip_day': [1, 5000], 'limits.per_conversation': [2, 200],
    'limits.max_input_chars': [100, 8000], 'retention.chat_days': [1, 365], 'retention.lead_days': [1, 1095]
  };
  var BOOLS = ['enabled', 'assistant.branding', 'leads.enabled', 'leads.offer_on_no_info', 'hours.enabled', 'privacy.require_consent'];

  function isEmail(s) { return typeof s === 'string' && s.length <= 190 && /^[^\s@"<>,;]+@[^\s@"<>,;]+\.[^\s@"<>,;]+$/.test(s); }

  /** Validates one settings leaf (spec "Settings" rules). Returns an error message or ''. */
  function validateSetting(path, v) {
    if (BOOLS.indexOf(path) >= 0) return typeof v === 'boolean' ? '' : 'Choose on or off.';
    if (path === 'pack') return /^[a-z_]{1,32}$/.test(v || '') ? '' : 'Choose a business type.';
    if (/^leads\.fields\.(email|message)$/.test(path)) return /^(optional|required|off)$/.test(v || '') ? '' : 'Choose optional, required or off.';
    if (path === 'leads.notify_email') return v === '' || isEmail(v) ? '' : 'Enter an email address, like sales@example.com, or leave it empty.';
    if (path === 'leads.webhook_url') return v === '' || (/^https:\/\//i.test(v || '') && isHttpUrl(v, 500)) ? '' : 'Enter an https:// address, or leave it empty.';
    if (path === 'hours.timezone') return typeof v === 'string' && v.length <= 64 && /^(UTC|[A-Za-z]+(\/[A-Za-z0-9_+\-]+){1,2})$/.test(v) ? '' : 'Enter a time zone like Asia/Dubai.';
    if (path === 'hours.week') {
      var he = hoursErrors(v);
      return Object.keys(he).map(function (d) { return DAY_NAMES[DAYS.indexOf(d)] + ': ' + he[d]; }).join(' ');
    }
    if (path === 'hours.closed_dates') return closedDatesError(v);
    if (/^(hours\.closed_note|privacy\.notice)\.(en|ar)$/.test(path)) return textLen(v, 0, 400);
    if (path === 'privacy.policy_url') return v === '' || isHttpUrl(v, 300) ? '' : 'Enter a full address, like https://example.com/privacy, or leave it empty.';
    if (path === 'site.name' || path === 'assistant.name') return textLen(v, 1, 80, 'a name');
    if (path === 'site.url') return typeof v === 'string' && isHttpUrl(v.trim(), 300) ? '' : 'Enter a full address, like https://example.com';
    if (path === 'assistant.contact_url') {
      if (typeof v !== 'string' || v.trim() === '') return '';
      return isHttpUrl(v.trim(), 300) ? '' : 'Enter a full address, like https://example.com/contact, or leave it empty.';
    }
    if (path === 'site.description' || path === 'assistant.topics' || path === 'assistant.extra_scope') return textLen(v, 0, 500);
    if (path === 'assistant.whatsapp') { var w = normalizeWhatsapp(v); return w.ok ? '' : w.error; }
    if (/^assistant\.greeting\.(en|ar)$/.test(path)) return textLen(v, 0, 300);
    if (/^assistant\.starters\.(en|ar)$/.test(path)) {
      if (!Array.isArray(v)) return 'Enter one question per line.';
      if (v.length > 4) return 'Use at most 4 questions (now ' + v.length + ').';
      for (var i = 0; i < v.length; i++) {
        if (typeof v[i] !== 'string' || !v[i].trim()) return 'Questions cannot be empty.';
        if (v[i].length > 80) return 'Question ' + (i + 1) + ' is too long: use at most 80 characters.';
      }
      return '';
    }
    if (path === 'assistant.color') return /^#[0-9a-f]{6}$/i.test(v || '') ? '' : 'Use a colour like #FACC15.';
    if (path === 'assistant.position') return v === 'right' || v === 'left' ? '' : 'Choose right or left.';
    if (path === 'assistant.theme') return v === 'auto' || v === 'light' || v === 'dark' ? '' : 'Choose a theme.';
    if (path === 'allowed_origins') {
      if (!Array.isArray(v)) return 'Enter one address per line.';
      if (v.length > 10) return 'Use at most 10 addresses.';
      for (var j = 0; j < v.length; j++) {
        if (!isOrigin(v[j])) return '"' + String(v[j]).slice(0, 60) + '" is not valid: use https://example.com with no path.';
      }
      return '';
    }
    if (INT_RULES[path]) return intRange(v, INT_RULES[path][0], INT_RULES[path][1]);
    return 'Unknown setting.';
  }

  /** { 'site.name': 'Acme', ... } -> { 'site.name': 'Enter a name.' } for the invalid ones. */
  function validateSettings(flat) {
    var out = {};
    Object.keys(flat).forEach(function (p) {
      var e = validateSetting(p, flat[p]);
      if (e) out[p] = e;
    });
    return out;
  }

  function isPlain(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }

  /** Objects saved whole (the week is one value). */
  var LEAVES = ['hours.week'];

  /** Nested object -> { 'a.b': leaf }. Arrays and LEAVES are leaves. */
  function flatten(obj, prefix, out) {
    out = out || {};
    Object.keys(obj || {}).forEach(function (k) {
      var p = prefix ? prefix + '.' + k : k;
      if (isPlain(obj[k]) && LEAVES.indexOf(p) < 0) flatten(obj[k], p, out);
      else out[p] = obj[k];
    });
    return out;
  }
  function unflatten(flat) {
    var out = {};
    Object.keys(flat).forEach(function (p) {
      var parts = p.split('.');
      var o = out;
      parts.slice(0, -1).forEach(function (k) { o = o[k] = isPlain(o[k]) ? o[k] : {}; });
      o[parts[parts.length - 1]] = flat[p];
    });
    return out;
  }

  /** Changed leaves of `cur` vs `orig` (flat maps), skipping locked paths. */
  function changedSettings(orig, cur, locked) {
    var out = {};
    Object.keys(cur).forEach(function (p) {
      if (locked && locked.indexOf(p) >= 0) return;
      if (JSON.stringify(cur[p]) !== JSON.stringify(orig[p])) out[p] = cur[p];
    });
    return out;
  }

  /** Maps a server field path (e.g. "assistant.starters.en.2") to the closest known one. */
  function closestPath(path, known) {
    var parts = String(path).split('.');
    while (parts.length) {
      var p = parts.join('.');
      if (known.indexOf(p) >= 0) return p;
      parts.pop();
    }
    return null;
  }

  /** Fact form rules. Returns { field: message }. */
  function validateFact(f) {
    var out = {};
    var e = textLen(f.topic, 1, 190, 'a topic');
    if (e) out.topic = e;
    e = textLen(f.fact, 1, 2000, 'the fact');
    if (e) out.fact = e;
    if (f.lang !== 'en' && f.lang !== 'ar') out.lang = 'Choose English or Arabic.';
    if (f.url && !isHttpUrl(String(f.url).trim(), 2000)) out.url = 'Enter a full address, like https://example.com/page, or leave it empty.';
    return out;
  }

  /** Key/account field before saving. `pattern` is the provider's account pattern when known. */
  function credentialError(field, value, pattern) {
    var v = String(value || '');
    if (!v) return 'Paste the value first.';
    if (/\s/.test(v)) return 'Remove the spaces: the value should be one word.';
    if (v.length > 400) return 'That is too long for a key.';
    if (field === 'account' && pattern) {
      try { if (!new RegExp(pattern).test(v)) return 'That does not look like an account ID.'; } catch (e) { /* ignore bad pattern */ }
    }
    return '';
  }

  function hasArabic(s) { return /[؀-ۿ]/.test(String(s || '')); }

  /** "2026-12-07 14:05:00" (UTC) -> Date, or null. */
  function parseUtc(s) {
    var m = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?)?/.exec(String(s || ''));
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  }

  /** "5 min ago", "3 h ago", "2 days ago" ... */
  function timeAgo(s, now) {
    var d = parseUtc(s);
    if (!d) return '';
    var sec = Math.round(((now || Date.now()) - d.getTime()) / 1000);
    if (sec < 60) return 'just now';
    if (sec < 3600) return Math.floor(sec / 60) + ' min ago';
    if (sec < 86400) return Math.floor(sec / 3600) + ' h ago';
    var days = Math.floor(sec / 86400);
    return days === 1 ? 'yesterday' : days + ' days ago';
  }

  function formatDuration(sec) {
    sec = Math.max(0, Math.round(+sec || 0));
    if (sec < 60) return sec + ' s';
    if (sec < 3600) return Math.ceil(sec / 60) + ' min';
    return Math.round(sec / 360) / 10 + ' h';
  }

  function formatNumber(n) {
    n = +n || 0;
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function formatPercent(r) {
    r = +r || 0;
    var p = r * 100;
    return (p > 0 && p < 1 ? p.toFixed(1) : String(Math.round(p))) + '%';
  }

  /** Chain card status -> { text, tone }. */
  function chainStatus(c) {
    if (c.status === 'resting') return { text: 'Resting' + (c.resting_for ? ' for ' + formatDuration(c.resting_for) : ''), tone: 'warn' };
    if (c.status === 'capped') return { text: 'Daily limit reached', tone: 'warn' };
    if (c.status === 'ok') return { text: 'Working', tone: 'ok' };
    if (c.status === 'paused') return { text: 'Paused', tone: 'warn' };
    if (c.status === 'skipped') return { text: 'Skipped' + (c.skip_reason ? ': ' + String(c.skip_reason) : ''), tone: 'bad' };
    if (c.status === 'disabled') return { text: 'Off', tone: 'muted' };
    return { text: String(c.status || 'Unknown'), tone: 'muted' };
  }

  /* ---- Money, AI mode and chain order (spec/v0.2.md 6.3) ---- */

  var AED_RATE = 3.6725;
  var PAID_MODES = ['free_first', 'paid_first', 'paid_only'];

  /** Up to 4 significant digits, trailing zeros dropped: 0.000375 -> "0.000375". */
  function smallNumber(n) {
    var s = n.toPrecision(4);
    if (/e/.test(s)) s = n.toFixed(8);
    return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  }

  /** "US$1.20"; under a cent up to 4 significant digits; "< US$0.0001" for tiny non-zero amounts. */
  function formatUsd(n) {
    n = +n;
    if (!isFinite(n)) n = 0;
    var neg = n < 0;
    var a = Math.abs(n);
    if (a > 0 && a < 0.0001) return (neg ? '-' : '') + '< US$0.0001';
    return (neg ? '-' : '') + 'US$' + (a === 0 || a >= 0.01 ? a.toFixed(2) : smallNumber(a));
  }

  /** USD -> AED at the fixed peg. */
  function aed(n) { return (+n || 0) * AED_RATE; }

  /** "AED 4.41" (same rounding rules as formatUsd). */
  function formatAed(usd) {
    var a = Math.abs(aed(usd));
    if (a > 0 && a < 0.0001) return '< AED 0.0001';
    return 'AED ' + (a === 0 || a >= 0.01 ? a.toFixed(2) : smallNumber(a));
  }

  /**
   * USD for one answer of `assumption` tokens (default 3,500 in, 500 out) at `price` (USD per 1M
   * tokens), rounded up to the micro-dollar like the server's Price::micros(); null without a price.
   */
  function answerCost(price, assumption) {
    if (!isPlain(price) || typeof price.input !== 'number' || typeof price.output !== 'number' || !isFinite(price.input) || !isFinite(price.output)) return null;
    var a = isPlain(assumption) ? assumption : {};
    var inT = a.input_tokens != null ? +a.input_tokens : 3500;
    var outT = a.output_tokens != null ? +a.output_tokens : 500;
    var micros = Math.ceil(inT * price.input + outT * price.output - 1e-9);
    return Math.max(0, micros) / 1e6;
  }

  /** Budget status -> { state, tone, pct, label }: green under 80 %, amber from 80 %, red when stopped. */
  function budgetState(st) {
    st = isPlain(st) ? st : {};
    var state = ['ok', 'warning', 'stopped'].indexOf(st.state) >= 0 ? st.state : 'off';
    var pct = Math.max(0, Math.min(100, +st.percent || 0));
    if (state === 'stopped') return { state: state, tone: 'bad', pct: 100, label: 'Paid AI paused' };
    if (state === 'warning') return { state: state, tone: 'warn', pct: pct, label: 'Over 80% used' };
    if (state === 'ok') return { state: state, tone: 'ok', pct: pct, label: 'Within budget' };
    return { state: 'off', tone: 'muted', pct: 0, label: 'Paid AI off' };
  }

  /** 'paid' for paid entries; everything else (free, refused) is in the free group. */
  function entryGroup(e) { return e && e.billing === 'paid' ? 'paid' : 'free'; }

  /**
   * Moves the entry at position `from` to position `to` within `group` ('free' or 'paid'), both
   * counted among that group's entries only. Returns a new list in stored order: the other
   * group's entries keep their places and order.
   */
  function moveEntry(list, from, to, group) {
    list = Array.isArray(list) ? list.slice() : [];
    var at = [];
    list.forEach(function (e, i) { if (entryGroup(e) === group) at.push(i); });
    if (from < 0 || from >= at.length || to < 0 || to >= at.length || from === to) return list;
    var members = at.map(function (i) { return list[i]; });
    var moved = members.splice(from, 1)[0];
    members.splice(to, 0, moved);
    at.forEach(function (i, k) { list[i] = members[k]; });
    return list;
  }

  /**
   * True when saving `after` ({ mode, monthly_usd }) needs the owner's confirmation, given
   * `before` ({ mode, confirmed, confirmed_budget_usd, host_confirmed }): turning a paid mode on,
   * or a budget above the confirmed one while a paid mode is on (spec/v0.2.md 3.4).
   */
  function needsConfirm(before, after) {
    before = isPlain(before) ? before : {};
    after = isPlain(after) ? after : {};
    if (PAID_MODES.indexOf(after.mode) < 0) return false;
    if (PAID_MODES.indexOf(before.mode) < 0) return true;
    if (before.host_confirmed) return false;
    if (!before.confirmed) return true;
    return Math.round((+after.monthly_usd || 0) * 100) > Math.round((+before.confirmed_budget_usd || 0) * 100);
  }

  /** Mode order of the two groups: [first, second] ('free'/'paid'), second null when unused. */
  function groupOrder(mode) {
    if (mode === 'paid_first') return ['paid', 'free'];
    if (mode === 'paid_only') return ['paid', null];
    if (mode === 'free_first') return ['free', 'paid'];
    return ['free', null];
  }

  /** Crawl status (Crawler::status) -> { finished, total, pct }. */
  function crawlProgress(c) {
    c = c || {};
    var finished = (+c.done || 0) + (+c.error || 0) + (+c.skipped || 0);
    var total = Math.max(+c.total || 0, finished);
    return { finished: finished, total: total, pct: total ? Math.min(100, Math.round(finished / total * 100)) : 0 };
  }

  /** `n` days ending at `end` (YYYY-MM-DD), filled from `days` (missing days are zero). */
  function fillDays(days, n, end) {
    var by = {};
    (days || []).forEach(function (d) { if (d && d.date) by[d.date] = d; });
    var e = parseUtc(end) || new Date();
    var out = [];
    for (var i = n - 1; i >= 0; i--) {
      var key = new Date(e.getTime() - i * 86400000).toISOString().slice(0, 10);
      var d = by[key] || {};
      out.push({ date: key, ok: +d.ok || 0, failed: +d.failed || 0, calls: +d.calls || 0, tokens: +d.tokens || 0, cost: +d.cost_usd || 0 });
    }
    return out;
  }

  /** Stacked bar geometry for the usage chart. */
  function barLayout(days, width, height) {
    var max = 0;
    days.forEach(function (d) { max = Math.max(max, d.ok + d.failed); });
    var scaleMax = max <= 4 ? 4 : niceMax(max);
    var slot = width / Math.max(1, days.length);
    var bw = Math.max(1, Math.min(28, slot * 0.7));
    return {
      max: scaleMax,
      bars: days.map(function (d, i) {
        var okH = d.ok / scaleMax * height;
        var failH = d.failed / scaleMax * height;
        var x = i * slot + (slot - bw) / 2;
        return { date: d.date, ok: d.ok, failed: d.failed, x: x, w: bw, okY: height - okH, okH: okH, failY: height - okH - failH, failH: failH };
      })
    };
  }
  function niceMax(v) {
    var p = Math.pow(10, Math.floor(Math.log10(v)));
    var steps = [1, 2, 2.5, 5, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * p >= v) return steps[i] * p;
    return 10 * p;
  }

  /** '#/conversations/12' -> { id: 'conversations', arg: '12' } */
  function parseRoute(hash) {
    var parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
    return { id: parts[0] || 'overview', arg: parts.length > 1 ? decodeURIComponent(parts.slice(1).join('/')) : '' };
  }

  /* ---- Leads, working hours (spec/week4.md) ---- */

  var DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  var DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  var HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

  /** Error for one day's time ranges ([["09:00","18:00"]], at most 2, start < end, no overlap), or ''. */
  function dayError(r) {
    if (!Array.isArray(r)) return 'Enter the opening times.';
    if (r.length > 2) return 'Use at most 2 time ranges a day.';
    for (var i = 0; i < r.length; i++) {
      if (!Array.isArray(r[i]) || !HHMM.test(r[i][0]) || !HHMM.test(r[i][1])) return 'Enter times like 09:00.';
      if (r[i][0] >= r[i][1]) return 'The opening time must be before the closing time.';
    }
    if (r.length === 2 && r[0][0] < r[1][1] && r[1][0] < r[0][1]) return 'The two time ranges overlap.';
    return '';
  }
  /** { mon: [...], ... } -> { mon: 'message' } for the bad days. */
  function hoursErrors(week) {
    var out = {};
    DAYS.forEach(function (d) { var e = dayError(isPlain(week) ? week[d] : null); if (e) out[d] = e; });
    return out;
  }
  /** Closed dates: YYYY-MM-DD real dates, each once, at most 60. */
  function closedDatesError(list) {
    if (!Array.isArray(list)) return 'Add dates one by one.';
    if (list.length > 60) return 'Use at most 60 dates.';
    for (var i = 0; i < list.length; i++) {
      var d = parseUtc(list[i]);
      if (!/^\d{4}-\d\d-\d\d$/.test(list[i]) || !d || d.toISOString().slice(0, 10) !== list[i]) return 'Use dates like 2026-12-02.';
      if (list.indexOf(list[i]) !== i) return list[i] + ' is in the list twice.';
    }
    return '';
  }

  /** E.164 ("+971501234567") -> "+971 50 123 4567" for UAE numbers, else unchanged. */
  function phoneText(p) {
    var s = String(p || '');
    var m = /^\+971(5\d|[2-9])(\d{3})(\d{4})$/.exec(s);
    return m ? '+971 ' + m[1] + ' ' + m[2] + ' ' + m[3] : s;
  }
  function isE164(p) { return /^\+[1-9]\d{7,14}$/.test(String(p || '')); }
  /** WhatsApp chat link for an E.164 number, or null. */
  function waLink(p) { return isE164(p) ? 'https://wa.me/' + String(p).slice(1) : null; }
  /** CSV download address for the leads list. */
  function exportHref(base, status) { return base + 'leads/export.csv?status=' + encodeURIComponent(status || 'all'); }

  /** { en, ar } or a string -> display text. */
  function tr(x) { return isPlain(x) ? String(x.en || x.ar || '') : String(x == null ? '' : x); }

  /** Pack lead fields of a lead -> [[label, value]] using the pack definitions (labels, choice options). */
  function fieldsSummary(fields, defs) {
    if (!isPlain(fields)) return [];
    return Object.keys(fields).filter(function (k) { return fields[k] !== '' && fields[k] != null; }).map(function (k) {
      var def = (defs || []).filter(function (f) { return f && f.id === k; })[0];
      var v = String(fields[k]);
      var opt = def && Array.isArray(def.options) ? def.options.filter(function (o) { return o && String(o.value) === v; })[0] : null;
      return [def ? tr(def.label) : k.replace(/_/g, ' '), opt ? tr(opt.label) : v];
    });
  }

  /* ---- Markdown subset for assistant replies (parsed to data, rendered with h()) ---- */

  var LIST_RE = /^\s*(?:([-*+])|\d{1,9}[.)])\s+(.*)$/;

  /** Text -> blocks: { t: 'p'|'h', c }, { t: 'pre', text }, { t: 'ul'|'ol', items: [c] }. Linear, no HTML. */
  function parseMarkdown(src) {
    var L = String(src == null ? '' : src).slice(0, 20000).replace(/\r\n?/g, '\n').split('\n');
    var out = [], para = [], i = 0, m;
    function endPara() { if (para.length) out.push({ t: 'p', c: inlineMd(para.join('\n'), 0) }); para = []; }
    while (i < L.length) {
      var ln = L[i];
      if (/^\s*```/.test(ln)) {
        endPara();
        var code = [];
        while (++i < L.length && !/^\s*```\s*$/.test(L[i])) code.push(L[i]);
        out.push({ t: 'pre', text: code.join('\n') });
        i++;
      } else if ((m = LIST_RE.exec(ln))) {
        endPara();
        var ol = !m[1], items = [];
        while (i < L.length && (m = LIST_RE.exec(L[i])) && !m[1] === ol) { items.push(inlineMd(m[2], 0)); i++; }
        out.push({ t: ol ? 'ol' : 'ul', items: items });
      } else if ((m = /^\s{0,3}#{1,6}\s+(.*)$/.exec(ln))) {
        endPara();
        out.push({ t: 'h', c: inlineMd(m[1], 0) });
        i++;
      } else {
        if (ln.trim()) para.push(ln); else endPara();
        i++;
      }
    }
    endPara();
    return out;
  }

  /** Inline: strings and { t: 'b'|'i', c }, { t: 'code', text }, { t: 'a', href, c } (http/https only). */
  function inlineMd(s, d) {
    var out = [], buf = '', i = 0, j, c, m;
    function push(x) { if (buf) out.push(buf); buf = ''; out.push(x); }
    while (i < s.length) {
      c = s.charAt(i);
      if (c === '`' && (j = s.indexOf('`', i + 1)) > i + 1) { push({ t: 'code', text: s.slice(i + 1, j) }); i = j + 1; continue; }
      if (d < 3 && (c === '*' || c === '_')) {
        m = s.charAt(i + 1) === c ? c + c : c;
        j = s.indexOf(m, i + m.length + 1);
        if (j > 0 && /\S/.test(s.charAt(i + m.length)) && /\S/.test(s.charAt(j - 1)) && (c === '*' || !/\w/.test(s.charAt(i - 1) + s.charAt(j + m.length)))) {
          push({ t: m.length > 1 ? 'b' : 'i', c: inlineMd(s.slice(i + m.length, j), d + 1) });
          i = j + m.length;
          continue;
        }
      }
      if (d < 3 && c === '[' && (m = /^\[([^\[\]\n]{1,300})\]\((https?:\/\/[^\s()]{1,2000})\)/.exec(s.slice(i, i + 2400))) && safeHref(m[2])) {
        push({ t: 'a', href: m[2], c: inlineMd(m[1], d + 1) });
        i += m[0].length;
        continue;
      }
      buf += c;
      i++;
    }
    if (buf) out.push(buf);
    return out;
  }

  function mdInline(list) {
    return list.map(function (x) {
      if (typeof x === 'string') return x;
      if (x.t === 'code') return h('code', { text: x.text });
      if (x.t === 'a') return h('a', { href: x.href, target: '_blank', rel: 'noopener noreferrer' }, mdInline(x.c));
      return h(x.t === 'b' ? 'strong' : 'em', null, mdInline(x.c));
    });
  }
  /** Markdown -> DOM nodes, built with h() only. */
  function renderMarkdown(src) {
    return parseMarkdown(src).map(function (b) {
      if (b.t === 'pre') return h('pre', null, h('code', { text: b.text }));
      if (b.items) return h(b.t, null, b.items.map(function (c) { return h('li', null, mdInline(c)); }));
      return h('p', { class: b.t === 'h' ? 'ya-md-h' : null }, mdInline(b.c));
    });
  }

  /* ---- DOM builder: text only ---- */

  var doc = typeof document !== 'undefined' ? document : null;
  var BLOCKED_PROP = /^(innerhtml|outerhtml|insertadjacenthtml|srcdoc|style|src|formaction|action|data)$/i;
  var BLOCKED_TAG = /^(script|iframe|object|embed|style|frame|base|meta|link)$/i;
  var DOM_PROPS = ['value', 'checked', 'disabled', 'readOnly', 'selected', 'hidden', 'indeterminate', 'open', 'multiple', 'required'];

  /** How h() applies a prop: 'blocked' | 'event' | 'text' | 'class' | 'href' | 'prop' | 'attr'. */
  function propKind(k) {
    if (BLOCKED_PROP.test(k)) return 'blocked';
    if (/^on/i.test(k)) return 'event';
    if (k === 'text') return 'text';
    if (k === 'class') return 'class';
    if (k === 'href') return 'href';
    if (DOM_PROPS.indexOf(k) >= 0) return 'prop';
    return 'attr';
  }

  /** href allowed by h(): http(s), an in-panel "#..." link, tel:+E.164 or a plain mailto: address. */
  function linkHref(v) {
    v = String(v);
    return /^(#[\w\-\/]*|tel:\+\d{8,15}|mailto:[^\s"'<>\\@?&#%]+@[^\s"'<>\\@?&#%]+)$/.test(v) ? v : safeHref(v);
  }

  /**
   * h('a', { href, text, class, onclick }, ...children). Strings become text nodes; HTML-ish
   * properties and tags are refused; href must be http(s) or an in-panel "#..." link.
   */
  function h(tag, props) {
    if (BLOCKED_TAG.test(tag)) throw new Error('Blocked tag: ' + tag);
    var node = doc.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        var kind = propKind(k);
        if (kind === 'blocked') throw new Error('Blocked property: ' + k);
        if (v == null) return;
        if (kind === 'event') {
          if (typeof v !== 'function') throw new Error('Handler must be a function: ' + k);
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (kind === 'text') node.textContent = String(v);
        else if (kind === 'class') node.className = String(v);
        else if (kind === 'href') {
          var u = linkHref(v);
          if (u) node.setAttribute('href', u);
        } else if (kind === 'prop') node[k] = v;
        else if (v !== false) node.setAttribute(k, v === true ? '' : String(v));
      });
    }
    add(node, Array.prototype.slice.call(arguments, 2));
    return node;
  }
  function add(node, kids) {
    kids.forEach(function (c) {
      if (c == null || c === false) return;
      if (Array.isArray(c)) add(node, c);
      else node.appendChild(typeof c === 'object' ? c : doc.createTextNode(String(c)));
    });
    return node;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      safeHref: safeHref, isHttpUrl: isHttpUrl, isOrigin: isOrigin, lines: lines, normalizeWhatsapp: normalizeWhatsapp,
      formatSetupCode: formatSetupCode, isSetupCode: isSetupCode, passwordError: passwordError,
      validateSetting: validateSetting, validateSettings: validateSettings, flatten: flatten, unflatten: unflatten,
      changedSettings: changedSettings, closestPath: closestPath, validateFact: validateFact, credentialError: credentialError,
      hasArabic: hasArabic, parseUtc: parseUtc, timeAgo: timeAgo, formatDuration: formatDuration, formatNumber: formatNumber,
      formatPercent: formatPercent, chainStatus: chainStatus, crawlProgress: crawlProgress, fillDays: fillDays,
      barLayout: barLayout, parseRoute: parseRoute, propKind: propKind, h: h, linkHref: linkHref,
      dayError: dayError, hoursErrors: hoursErrors, closedDatesError: closedDatesError, phoneText: phoneText, waLink: waLink,
      exportHref: exportHref, fieldsSummary: fieldsSummary, isEmail: isEmail, parseMarkdown: parseMarkdown, renderMarkdown: renderMarkdown,
      formatUsd: formatUsd, aed: aed, formatAed: formatAed, answerCost: answerCost, budgetState: budgetState, moveEntry: moveEntry,
      needsConfirm: needsConfirm, entryGroup: entryGroup, groupOrder: groupOrder,
      _setDocument: function (d) { doc = d; }
    };
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  /* ==== Browser: config, state, API ==== */

  var ROOT = document.getElementById('yuzu-admin');
  if (!ROOT) return;

  var CONFIG = (function () {
    try {
      // The config is JSON, either in a data-config attribute on #yuzu-admin (the WordPress
      // plugin, whose shell has no inline script) or in <script type="application/json">.
      var attr = ROOT.getAttribute('data-config');
      var n = attr ? null : document.getElementById('yuzu-admin-config');
      var c = attr ? JSON.parse(attr) : n ? JSON.parse(n.textContent || '{}') : {};
      return isPlain(c) ? c : {};
    } catch (e) { return {}; }
  })();
  var API = new URL(typeof CONFIG.api === 'string' && CONFIG.api ? CONFIG.api : './api/', document.baseURI).href;
  var S = { auth: 'password', authenticated: false, csrf: null, version: '', publicApi: CONFIG.public_api || '', notice: '' };

  var MESSAGES = {
    network: "Can't reach the server. Check your connection and try again.",
    unauthorized: 'Please log in again.',
    forbidden: 'Your session token is out of date. Reload the page and try again.',
    wrong_password: "That password isn't right.",
    wrong_code: "That setup code isn't right. Check it and try again.",
    invalid: 'Check the highlighted fields.',
    not_found: "That item doesn't exist any more.",
    rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
    busy: 'A crawl is already running.',
    server_error: 'Something went wrong on the server. Please try again.',
    confirm_required: 'Confirm paid AI and its monthly budget to save this.',
    paid_off: 'Paid AI is off. Turn it on in AI mode, with a budget, first.'
  };

  function ApiError(status, body, retryAfter) {
    body = isPlain(body) ? body : {};
    this.status = status;
    this.code = typeof body.error === 'string' ? body.error : status ? 'http_' + status : 'network';
    this.fields = isPlain(body.fields) ? body.fields : {};
    this.retryAfter = retryAfter ? parseInt(retryAfter, 10) || 0 : 0;
    var m = typeof body.message === 'string' && body.message ? body.message : MESSAGES[this.code];
    this.message = m || 'Something went wrong (error ' + status + '). Please try again.';
    if (this.code === 'rate_limited' && this.retryAfter) this.message += ' (about ' + formatDuration(this.retryAfter) + ')';
  }

  /** JSON API call. `raw`: resolve with the response text when the status is OK (file downloads). */
  function api(method, path, body, raw) {
    var opt = { method: method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (method !== 'GET' && S.csrf) opt.headers['X-Yuzu-CSRF'] = S.csrf;
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    return fetch(API + path, opt).then(function (res) {
      return res.text().then(function (t) {
        if (raw && res.ok) return t;
        var data = null;
        try { data = t ? JSON.parse(t) : null; } catch (e) { /* not JSON */ }
        if (res.ok && isPlain(data) && data.ok !== false) return data;
        var err = new ApiError(res.status, data, res.headers.get('Retry-After'));
        if (err.code === 'unauthorized' && S.authenticated) {
          err.handled = true;
          sessionExpired();
        }
        throw err;
      });
    }, function () {
      throw new ApiError(0, { error: 'network' });
    });
  }

  function qs(params) {
    var out = [];
    Object.keys(params).forEach(function (k) {
      if (params[k] !== '' && params[k] != null) out.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    });
    return out.length ? '?' + out.join('&') : '';
  }

  function applySession(d) {
    S.auth = d.auth === 'host' ? 'host' : 'password';
    S.authenticated = !!d.authenticated;
    S.setupNeeded = !!d.setup_needed;
    S.csrf = typeof d.csrf === 'string' ? d.csrf : null;
    S.version = typeof d.version === 'string' ? d.version : '';
    if (typeof d.public_api === 'string' && d.public_api) S.publicApi = d.public_api;
  }

  /* ==== UI helpers ==== */

  var uidN = 0;
  function uid(p) { return 'ya-' + (p || 'x') + '-' + (++uidN); }

  var SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs, kids) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  var ICONS = {
    check: 'M5 12.5l4.5 4.5L19.5 7',
    dot: 'M12 12m-4 0a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
    menu: 'M4 7h16M4 12h16M4 17h16',
    ext: 'M7 17L17 7M8.5 7H17v8.5',
    x: 'M7 7l10 10M17 7L7 17'
  };
  function icon(name) {
    return svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false', class: 'ya-icon' }, [svg('path', { d: ICONS[name] })]);
  }

  function btn(label, opts, onclick) {
    opts = opts || {};
    return h('button', { type: opts.submit ? 'submit' : 'button', class: 'ya-btn' + (opts.kind ? ' ya-btn-' + opts.kind : ''), onclick: onclick, disabled: !!opts.disabled, 'aria-label': opts.aria }, label);
  }

  /** A link from data: <a> only for http(s), else plain text. */
  function extLink(url, text, cls) {
    var href = safeHref(url);
    var label = text == null || text === '' ? String(url || '') : String(text);
    if (!href) return h('span', { class: (cls || '') + ' ya-unsafe', dir: 'auto', text: label });
    return h('a', { href: href, target: '_blank', rel: 'noopener noreferrer', class: cls, dir: 'auto' }, label);
  }

  function badge(text, tone) { return h('span', { class: 'ya-badge' + (tone ? ' ya-' + tone : ''), text: text }); }
  /** <dt>label</dt><dd>value</dd> pair for a .ya-dl list; strings become text. */
  function di(label, value, cls) { return [h('dt', { text: label }), h('dd', { class: cls, dir: 'auto' }, value == null || value === '' ? '–' : value)]; }
  function hint(text, dir) { return h('p', { class: 'ya-hint', dir: dir, text: text }); }
  function failFlash(e) { if (!e.handled) flash(e.message, 'bad'); }
  function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  function status() { return h('p', { class: 'ya-status', role: 'status', 'aria-live': 'polite' }); }
  function setStatus(el, text, tone) {
    el.textContent = text || '';
    el.className = 'ya-status' + (tone ? ' ya-' + tone : '');
  }

  function loadingEl(text) { return h('p', { class: 'ya-loading', role: 'status' }, h('span', { class: 'ya-spin', 'aria-hidden': 'true' }), text || 'Loading…'); }
  function emptyEl(text, action) { return h('div', { class: 'ya-empty' }, h('p', { text: text }), action); }
  function errorEl(err, retry) {
    return h('div', { class: 'ya-error', role: 'alert' }, h('p', { text: err && err.message ? err.message : MESSAGES.server_error }), retry && btn('Try again', {}, retry));
  }

  /** Runs fn() -> promise into `box` with loading/error states; `alive()` guards stale screens. */
  function load(box, fn, render, alive) {
    box.replaceChildren(loadingEl());
    fn().then(function (d) {
      if (!alive()) return;
      box.replaceChildren();
      render(d);
    }, function (e) {
      if (!alive() || e.handled) return;
      if (!(e instanceof ApiError)) console.error(e);
      box.replaceChildren(errorEl(e, function () { load(box, fn, render, alive); }));
    });
  }

  function card(title, kids, opts) {
    opts = opts || {};
    var id = opts.id || uid('c');
    return h('section', { class: 'ya-card' + (opts.cls ? ' ' + opts.cls : ''), 'aria-labelledby': title ? id + '-t' : null, id: opts.anchor },
      title ? h('div', { class: 'ya-card-head' }, h('h2', { id: id + '-t', text: title }), opts.aside) : null,
      kids);
  }

  /** Labelled form field. Returns { wrap, input, setError(msg) }. */
  function field(o) {
    var id = uid('f');
    var input;
    if (o.type === 'textarea') input = h('textarea', { id: id, rows: o.rows || 3, maxlength: o.maxlength, dir: o.dir, placeholder: o.placeholder, readOnly: !!o.readOnly });
    else if (o.type === 'select') {
      input = h('select', { id: id, disabled: !!o.readOnly }, o.options.map(function (p) { return h('option', { value: p[0], text: p[1] }); }));
    } else {
      input = h('input', {
        id: id, type: o.type || 'text', dir: o.dir, placeholder: o.placeholder, autocomplete: o.autocomplete || 'off',
        min: o.min, max: o.max, maxlength: o.maxlength, inputmode: o.inputmode, readOnly: !!o.readOnly, spellcheck: o.spellcheck
      });
    }
    if (o.value != null) input.value = o.value;
    if (o.required) input.required = true;
    var hint = o.hint ? h('p', { class: 'ya-hint', id: id + '-h', text: o.hint }) : null;
    var lock = o.readOnly && o.lockNote ? h('p', { class: 'ya-hint ya-lock', text: o.lockNote }) : null;
    var err = h('p', { class: 'ya-field-err', id: id + '-e', hidden: true });
    input.setAttribute('aria-describedby', (hint ? id + '-h ' : '') + id + '-e');
    var label = h('label', { for: id }, o.label, o.optional ? h('span', { class: 'ya-opt', text: ' (optional)' }) : null);
    var wrap = h('div', { class: 'ya-field' + (o.cls ? ' ' + o.cls : '') }, label, hint, o.wrapInput ? o.wrapInput(input) : input, o.extra, lock, err);
    return {
      wrap: wrap, input: input,
      setError: function (msg) {
        err.textContent = msg || '';
        err.hidden = !msg;
        if (msg) input.setAttribute('aria-invalid', 'true');
        else input.removeAttribute('aria-invalid');
      }
    };
  }

  function checkbox(label, checked, note, readOnly) {
    var id = uid('cb');
    var input = h('input', { type: 'checkbox', id: id, checked: !!checked, disabled: !!readOnly });
    var err = h('p', { class: 'ya-field-err', hidden: true });
    var wrap = h('div', { class: 'ya-field ya-check' }, h('label', { for: id }, input, h('span', { text: label })), note ? hint(note) : null, err);
    return { wrap: wrap, input: input, setError: function (m) { err.textContent = m || ''; err.hidden = !m; } };
  }

  /** Password input with a Show/Hide toggle. */
  function passwordField(o) {
    var toggle;
    var f = field(Object.assign({}, o, {
      type: 'password',
      wrapInput: function (input) {
        toggle = h('button', { type: 'button', class: 'ya-btn ya-btn-ghost ya-show', 'aria-pressed': 'false', 'aria-label': 'Show ' + o.label.toLowerCase() }, 'Show');
        toggle.addEventListener('click', function () {
          var show = input.type === 'password';
          input.type = show ? 'text' : 'password';
          toggle.textContent = show ? 'Hide' : 'Show';
          toggle.setAttribute('aria-pressed', String(show));
        });
        return h('div', { class: 'ya-pw' }, input, toggle);
      }
    }));
    return f;
  }

  /** Accessible modal built on <dialog>. Returns the dialog; onClose runs once when it closes. */
  function openDialog(o) {
    var prev = document.activeElement;
    var id = uid('dlg');
    var dlg = h('dialog', { class: 'ya-dialog' + (o.wide ? ' ya-dialog-wide' : ''), 'aria-labelledby': id },
      h('h2', { id: id, text: o.title }), o.body, o.actions ? h('div', { class: 'ya-actions' }, o.actions) : null);
    dlg.addEventListener('close', function () {
      dlg.remove();
      if (prev && prev.focus && document.contains(prev)) prev.focus();
      if (o.onClose) o.onClose();
    });
    document.body.appendChild(dlg);
    dlg.showModal();
    return dlg;
  }

  function confirmBox(title, message, okLabel) {
    return new Promise(function (resolve) {
      var ok = false;
      var dlg;
      var no = btn('Cancel', {}, function () { dlg.close(); });
      var yes = btn(okLabel || 'Delete', { kind: 'danger' }, function () { ok = true; dlg.close(); });
      dlg = openDialog({ title: title, body: h('p', { text: message }), actions: [no, yes], onClose: function () { resolve(ok); } });
      no.focus();
    });
  }

  /** Paging row for list answers { total, page, per_page }. */
  function pager(d, go) {
    var per = +d.per_page || 25;
    var pages = Math.max(1, Math.ceil((+d.total || 0) / per));
    var page = Math.min(+d.page || 1, pages);
    if (pages <= 1) return null;
    return h('nav', { class: 'ya-pager', 'aria-label': 'Pages' },
      btn('Previous', { disabled: page <= 1 }, function () { go(page - 1); }),
      h('span', { text: 'Page ' + page + ' of ' + pages }),
      btn('Next', { disabled: page >= pages }, function () { go(page + 1); }));
  }

  function searchBox(label, value, onSearch) {
    var id = uid('q');
    var input = h('input', { type: 'search', id: id, placeholder: label, autocomplete: 'off' });
    input.value = value || '';
    var timer = 0;
    input.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(function () { onSearch(input.value.trim()); }, 350);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); onSearch(input.value.trim()); }
    });
    return h('div', { class: 'ya-search', role: 'search' }, h('label', { for: id, class: 'ya-sr', text: label }), input);
  }

  function segmented(label, options, value, onChange) {
    var group = h('div', { class: 'ya-seg', role: 'group', 'aria-label': label });
    options.forEach(function (o) {
      var b = h('button', { type: 'button', 'aria-pressed': String(o[0] === value), text: o[1] });
      b.addEventListener('click', function () {
        Array.prototype.forEach.call(group.children, function (c) { c.setAttribute('aria-pressed', 'false'); });
        b.setAttribute('aria-pressed', 'true');
        onChange(o[0]);
      });
      group.appendChild(b);
    });
    return group;
  }

  function dateText(s) {
    var d = parseUtc(s);
    if (!d) return '';
    return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function timeEl(s, rel) {
    var d = parseUtc(s);
    if (!d) return h('span', { text: '' });
    return h('time', { datetime: d.toISOString(), title: dateText(s), text: rel ? timeAgo(s) : dateText(s) });
  }

  function stat(label, value, href) {
    var v = h('span', { class: 'ya-stat-v' + (String(value).length > 9 ? ' ya-stat-s' : ''), text: value });
    return h('div', { class: 'ya-stat' }, href ? h('a', { href: href }, v) : v, h('span', { class: 'ya-stat-l', text: label }));
  }

  /** Copy button for a read-only textarea; without clipboard access it selects the text instead. */
  function copyRow(area, label, primary) {
    var st = status();
    return h('div', { class: 'ya-row' }, btn(label, { kind: primary ? 'primary' : '' }, function () {
      var c = navigator.clipboard;
      (c && c.writeText ? c.writeText(area.value) : Promise.reject()).then(function () { setStatus(st, 'Copied.', 'ok'); }, function () {
        area.focus();
        area.select();
        setStatus(st, 'Press Ctrl+C (or Cmd+C) to copy the selected text.');
      });
    }), st);
  }

  /** Saves text as a file (Blob + object URL). */
  function download(text, name, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type || 'application/json' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /** Read-only textarea (embed code, policy text). */
  function codeArea(value, label, rows, dir) {
    var a = h('textarea', { class: 'ya-code', readOnly: true, rows: rows || 2, 'aria-label': label, spellcheck: 'false', dir: dir });
    a.value = typeof value === 'string' ? value : '';
    return a;
  }

  /** Lead status pill. */
  var LEAD_STATUS = [['new', 'New'], ['contacted', 'Contacted'], ['closed', 'Closed']];
  function statusPill(s) {
    var t = LEAD_STATUS.filter(function (x) { return x[0] === s; })[0];
    return badge(t ? t[1] : String(s || '?'), s === 'new' ? 'new' : s === 'contacted' ? 'info' : null);
  }

  /** Phone as a tel: link plus a WhatsApp link (only for E.164 numbers). */
  function phoneLinks(p) {
    var wa = waLink(p);
    if (!wa) return h('span', { dir: 'ltr', text: String(p || '–') });
    return h('span', { class: 'ya-phone' }, h('a', { href: 'tel:' + p, dir: 'ltr', text: phoneText(p) }),
      h('a', { href: wa, target: '_blank', rel: 'noopener noreferrer', class: 'ya-wa', 'aria-label': 'WhatsApp ' + phoneText(p) + ' (opens in a new tab)', text: 'WhatsApp' }));
  }

  function mailLink(e) {
    var t = String(e);
    return linkHref('mailto:' + t) ? h('a', { href: 'mailto:' + t, class: 'ya-url', text: t }) : h('span', { class: 'ya-url ya-unsafe', text: t });
  }

  /** Pack list (labels for lead fields), loaded once. */
  var packsP = null;
  function packs() {
    packsP = packsP || api('GET', 'packs').then(function (d) { return Array.isArray(d.items) ? d.items : []; }, function (e) { packsP = null; if (e.handled) throw e; return []; });
    return packsP;
  }
  function packFields(list) {
    var out = [];
    list.forEach(function (p) { if (Array.isArray(p.lead_fields)) out = out.concat(p.lead_fields); });
    return out;
  }

  /* ==== Auth screens ==== */

  function authFrame(title, intro, form) {
    ROOT.replaceChildren(h('main', { class: 'ya-auth', id: 'ya-main' },
      h('div', { class: 'ya-auth-card' },
        h('p', { class: 'ya-logo' }, h('span', { class: 'ya-logo-mark', 'aria-hidden': 'true' }), 'Yuzu AI'),
        h('h1', { text: title, tabindex: '-1' }),
        intro,
        form)));
    var h1 = ROOT.querySelector('h1');
    if (h1) h1.focus();
    document.title = title + ' · Yuzu AI';
  }

  function onAuthed(d) {
    applySession(d);
    S.notice = '';
    showApp();
  }

  function showSetup() {
    var code = field({ label: 'Setup code', placeholder: 'XXXX-XXXX-XXXX', autocomplete: 'off', spellcheck: 'false', hint: 'Shown in your server console or on the install page. It looks like ABCD-EFGH-JKLM.' });
    code.input.addEventListener('input', function () {
      var pos = code.input.value.length === code.input.selectionStart;
      code.input.value = formatSetupCode(code.input.value);
      if (pos) code.input.selectionStart = code.input.selectionEnd = code.input.value.length;
    });
    var pw = passwordField({ label: 'Choose a password', autocomplete: 'new-password', hint: 'At least 10 characters.' });
    var pw2 = passwordField({ label: 'Type it again', autocomplete: 'new-password' });
    var st = status();
    var submit = btn('Create password and continue', { submit: true, kind: 'primary' });
    var form = h('form', { class: 'ya-form', novalidate: true }, code.wrap, pw.wrap, pw2.wrap, st, submit);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      [code, pw, pw2].forEach(function (f) { f.setError(''); });
      var bad = null;
      if (!isSetupCode(code.input.value)) { code.setError('Enter the 12-character setup code.'); bad = bad || code; }
      var pe = passwordError(pw.input.value);
      if (pe) { pw.setError(pe); bad = bad || pw; } else if (pw.input.value !== pw2.input.value) { pw2.setError("The two passwords don't match."); bad = bad || pw2; }
      if (bad) { setStatus(st, 'Check the highlighted fields.', 'bad'); bad.input.focus(); return; }
      submit.disabled = true;
      setStatus(st, 'Setting up…');
      api('POST', 'setup', { code: code.input.value, password: pw.input.value }).then(onAuthed, function (err) {
        submit.disabled = false;
        if (err.code === 'setup_done') return boot();
        if (err.code === 'wrong_code') { code.setError(err.message); code.input.focus(); }
        if (err.fields.password) pw.setError(err.fields.password);
        if (err.fields.code) code.setError(err.fields.code);
        setStatus(st, err.message, 'bad');
      });
    });
    authFrame('Set up your Yuzu panel', h('p', { class: 'ya-lead', text: 'Welcome! Enter the setup code from your server, then choose a password for this panel.' }), form);
  }

  function showLogin() {
    var pw = passwordField({ label: 'Password', autocomplete: 'current-password' });
    var st = status();
    var submit = btn('Log in', { submit: true, kind: 'primary' });
    var form = h('form', { class: 'ya-form', novalidate: true },
      S.notice ? h('p', { class: 'ya-notice', role: 'alert', text: S.notice }) : null, pw.wrap, st, submit);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      pw.setError('');
      if (!pw.input.value) { pw.setError('Enter your password.'); pw.input.focus(); return; }
      submit.disabled = true;
      setStatus(st, 'Logging in…');
      api('POST', 'login', { password: pw.input.value }).then(onAuthed, function (err) {
        submit.disabled = false;
        if (err.code === 'wrong_password') pw.setError(err.message);
        setStatus(st, err.message, 'bad');
        pw.input.select();
        pw.input.focus();
      });
    });
    authFrame('Log in', h('p', { class: 'ya-lead', text: 'Log in to manage your AI assistant.' }), form);
    pw.input.focus();
  }

  function sessionExpired() {
    if (!S.authenticated) return;
    S.authenticated = false;
    S.csrf = null;
    stopCrawl();
    document.querySelectorAll('dialog').forEach(function (d) { d.remove(); });
    if (S.auth === 'host') {
      authFrame('Session ended', h('p', { class: 'ya-lead', text: 'Your login has ended. Log in to your site again, then reload this page.' }), btn('Reload', { kind: 'primary' }, function () { location.reload(); }));
      return;
    }
    S.notice = 'Your session ended. Please log in again.';
    showLogin();
  }

  /* ==== App shell and router ==== */

  var ROUTES = [
    ['overview', 'Overview', screenOverview],
    ['leads', 'Leads', screenLeads],
    ['keys', 'AI providers', screenKeys],
    ['ai', 'AI mode', screenAi],
    ['settings', 'Assistant', screenSettings],
    ['knowledge', 'Knowledge', screenKnowledge],
    ['conversations', 'Conversations', screenConversations],
    ['unanswered', 'Unanswered', screenUnanswered],
    ['usage', 'Usage', screenUsage],
    ['privacy', 'Privacy', screenPrivacy]
  ];
  var shell = null;
  var view = 0;

  function showApp() {
    var links = ROUTES.map(function (r) {
      return h('li', null, h('a', { href: '#/' + r[0], 'data-route': r[0] }, r[1], r[0] === 'leads' ? h('span', { class: 'ya-count', hidden: true }) : null));
    });
    var nav = h('nav', { class: 'ya-nav', id: 'ya-nav', 'aria-label': 'Main' }, h('ul', null, links));
    var menuBtn = h('button', { type: 'button', class: 'ya-menu', 'aria-expanded': 'false', 'aria-controls': 'ya-nav' }, icon('menu'), h('span', { text: 'Menu' }));
    menuBtn.addEventListener('click', function () {
      var open = menuBtn.getAttribute('aria-expanded') !== 'true';
      menuBtn.setAttribute('aria-expanded', String(open));
      side.classList.toggle('ya-open', open);
    });
    var account = h('div', { class: 'ya-account' },
      S.auth === 'password' ? h('a', { href: '#/password', 'data-route': 'password', text: 'Change password' }) : null,
      S.auth === 'password' ? btn('Log out', { kind: 'ghost' }, logout) : null,
      S.version ? h('p', { class: 'ya-version', text: 'Yuzu ' + S.version }) : null);
    var side = h('div', { class: 'ya-side' },
      h('div', { class: 'ya-brand' }, h('p', { class: 'ya-logo' }, h('span', { class: 'ya-logo-mark', 'aria-hidden': 'true' }), 'Yuzu AI'), menuBtn),
      h('div', { class: 'ya-side-body' }, nav, account));
    var main = h('main', { class: 'ya-main', id: 'ya-main', tabindex: '-1' });
    ROOT.replaceChildren(h('a', { href: '#ya-main', class: 'ya-skip', text: 'Skip to content', onclick: function (e) { e.preventDefault(); main.focus(); } }),
      h('div', { class: 'ya-app' }, side, main));
    shell = { main: main, side: side, menuBtn: menuBtn };
    route();
    leadCount();
  }

  /** Sidebar badge: number of leads with status "new". */
  function leadCount() {
    api('GET', 'leads' + qs({ status: 'new', per_page: 1 })).then(function (d) { setLeadCount(+d.total || 0); }, function () { /* older backend */ });
  }
  function setLeadCount(n) {
    var el = shell && shell.side.querySelector('.ya-count');
    if (!el) return;
    el.hidden = !n;
    el.replaceChildren(n > 99 ? '99+' : String(n), h('span', { class: 'ya-sr', text: ' new' }));
  }

  function logout() {
    api('POST', 'logout').catch(function () { /* logged out anyway */ }).then(function () {
      S.authenticated = false;
      S.csrf = null;
      S.notice = 'You have logged out.';
      stopCrawl();
      shell = null;
      showLogin();
    });
  }

  function route() {
    if (!shell || !S.authenticated) return;
    var r = parseRoute(location.hash);
    var def = null;
    ROUTES.forEach(function (x) { if (x[0] === r.id) def = x; });
    if (r.id === 'password' && S.auth === 'password') def = ['password', 'Change password', screenPassword];
    if (!def) { location.replace('#/overview'); return; }
    var my = ++view;
    var alive = function () { return my === view && !!shell && S.authenticated; };
    crawlUi = null;
    shell.side.classList.remove('ya-open');
    shell.menuBtn.setAttribute('aria-expanded', 'false');
    shell.side.querySelectorAll('[data-route]').forEach(function (a) {
      if (a.getAttribute('data-route') === def[0]) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    var main = shell.main;
    main.replaceChildren();
    document.title = def[1] + ' · Yuzu AI';
    eyebrow = def[1].toLowerCase();
    def[2](main, r.arg, alive);
    var h1 = main.querySelector('h1');
    if (h1 && route.moved) { h1.setAttribute('tabindex', '-1'); h1.focus(); }
    route.moved = true;
  }
  window.addEventListener('hashchange', route);

  var eyebrow = '';
  function pageHead(title, intro, aside) {
    return h('header', { class: 'ya-page-head' }, h('div', null, eyebrow ? h('p', { class: 'ya-eyebrow', text: '// ' + eyebrow }) : null, h('h1', { text: title }), intro ? h('p', { class: 'ya-lead', text: intro }) : null), aside);
  }

  /* ==== Overview ==== */

  var CHECK_LINKS = { site: '#/settings', key: '#/keys', knowledge: '#/knowledge', contact: '#/settings', leads: '#/settings/leads', widget: null };

  function screenOverview(main, arg, alive) {
    main.appendChild(pageHead('Overview', 'How your assistant is doing this week.'));
    var box = h('div', { class: 'ya-stack' });
    main.appendChild(box);
    load(box, function () { return api('GET', 'overview'); }, function (d) {
      if (d.enabled === false) box.appendChild(h('p', { class: 'ya-banner ya-warn' }, 'The assistant is switched off, so visitors don\'t see it. ', h('a', { href: '#/settings', text: 'Turn it on in Assistant settings' }), '.'));
      else if (d.ready === false) box.appendChild(h('p', { class: 'ya-banner ya-warn', text: 'Your assistant is not live yet. Finish the steps below.' }));
      else box.appendChild(h('p', { class: 'ya-banner ya-ok', text: 'Your assistant is live.' }));

      var embedArea = codeArea(d.embed, 'Embed code');

      var list = h('ul', { class: 'ya-checklist' });
      (Array.isArray(d.checklist) ? d.checklist : []).forEach(function (c) {
        var link = CHECK_LINKS[c.id];
        var action = c.done ? null : link ? h('a', { href: link, class: 'ya-btn ya-btn-small', text: 'Set up' })
          : c.id === 'widget' ? btn('Show the code', { kind: 'small' }, function () { embedArea.focus(); embedArea.select(); }) : null;
        list.appendChild(h('li', { class: c.done ? 'ya-done' : '' },
          h('span', { class: 'ya-tick', 'aria-hidden': 'true' }, c.done ? icon('check') : null),
          h('span', { class: 'ya-check-label' }, String(c.label || c.id), h('span', { class: 'ya-sr', text: c.done ? ' (done)' : ' (to do)' })),
          action));
      });
      box.appendChild(card('Setup checklist', list));

      var bud = isPlain(d.budget) ? d.budget : null;
      if (bud && bud.state && bud.state !== 'off') {
        box.appendChild(card('AI budget', [budgetBanners(bud, bud.mode, bud.confirmed), budgetBar(bud),
          h('p', { class: 'ya-hint' }, 'AI mode: ' + modeName(bud.mode) + '. ', h('a', { href: '#/ai', text: 'Change the mode or budget' }), '.')]));
      } else if (bud && PAID_MODES.indexOf(bud.mode) >= 0 && bud.confirmed === false) {
        budgetBanners(bud, bud.mode, false).forEach(function (x) { box.appendChild(x); });
      }

      var chain = Array.isArray(d.chain) ? d.chain : [];
      var chainBody = chain.length ? h('div', { class: 'ya-grid' }, chain.map(function (c) {
        var s = chainStatus(c);
        var cap = +c.cap_today || 0;
        var used = +c.calls_today || 0;
        var meter = h('span', { class: 'ya-meter-fill' });
        meter.style.width = (cap ? Math.min(100, used / cap * 100) : 0) + '%';
        var paid = c.billing === 'paid';
        return h('div', { class: 'ya-tile' },
          h('div', { class: 'ya-tile-head' }, h('strong', { text: String(c.label || c.provider) }), h('span', { class: 'ya-badges' }, badge(paid ? 'Paid' : 'Free', paid ? 'warn' : 'ok'), badge(s.text, s.tone))),
          paid && c.price ? h('p', { class: 'ya-muted', text: priceText(c.price) + ' per 1M tokens (in / out)' }) : null,
          c.geo_only ? h('p', { class: 'ya-muted', text: 'Only for visitors outside the EEA, the UK and Switzerland.' }) : null,
          h('p', { class: 'ya-muted', text: formatNumber(used) + (cap ? ' of ' + formatNumber(cap) : '') + ' calls today' }),
          cap ? h('span', { class: 'ya-meter', role: 'img', 'aria-label': formatNumber(used) + ' of ' + formatNumber(cap) + ' daily calls used' }, meter) : null);
      })) : emptyEl('No AI models are ready yet. Add a free key to get started.', h('a', { href: '#/keys', class: 'ya-btn ya-btn-primary', text: 'Add an AI key' }));
      var skipped = Array.isArray(d.skipped) && d.skipped.length ? h('ul', { class: 'ya-notes' }, d.skipped.map(function (s) { return h('li', { text: 'Skipped: ' + String(s) }); })) : null;
      box.appendChild(card('AI models', [hint('Yuzu tries these in order. If one is resting, paused or at its daily limit, the next one answers.'), chainBody, skipped], { aside: h('a', { href: '#/ai', class: 'ya-btn ya-btn-small', text: 'AI order' }) }));

      var w = d.week || {};
      box.appendChild(card('Last 7 days', h('div', { class: 'ya-stats' },
        stat('Conversations', formatNumber(w.conversations), '#/conversations'),
        w.leads != null ? stat('Leads', formatNumber(w.leads), '#/leads') : null,
        stat('Messages', formatNumber(w.messages)),
        stat('Unanswered', formatNumber(w.unanswered), '#/unanswered'),
        stat('Helpful', formatNumber(w.thumbs_up)),
        stat('Not helpful', formatNumber(w.thumbs_down)),
        stat('Backup model used', formatPercent(w.fallback_rate)))));

      var k = d.knowledge || {};
      var langs = isPlain(k.languages) ? Object.keys(k.languages).map(function (l) { return (l || '?') + ': ' + formatNumber(k.languages[l]); }).join(', ') : '';
      box.appendChild(card('Knowledge', [h('div', { class: 'ya-stats' },
        stat('Pages', formatNumber(k.documents), '#/knowledge/pages'),
        stat('Text sections', formatNumber(k.chunks)),
        stat('Facts', formatNumber(k.facts), '#/knowledge')),
      h('p', { class: 'ya-muted', text: (langs ? 'Languages: ' + langs + '. ' : '') + (k.last_crawl ? 'Last crawl: ' + dateText(k.last_crawl) + '.' : 'The website has not been crawled yet.') })]));

      box.appendChild(card('Add Yuzu to your website', [
        h('p', { text: 'Paste this line into your website, just before </body>. Your web designer can do this in a minute.' }),
        embedArea, copyRow(embedArea, 'Copy code', true)
      ], { anchor: 'ya-embed' }));
    }, alive);
  }

  /* ==== AI providers (#/keys) ==== */

  var SOURCE_TEXT = {
    env: 'Set by an environment variable on your server. Change it there.',
    host: "Set in your site's config. Change it there.",
    panel: 'Saved in this panel.',
    none: 'Not set.'
  };
  var MODE_TEXT = [
    ['free_only', 'Free only', 'Paid providers are saved but never called.'],
    ['free_first', 'Free first, paid as backup', 'Free models answer first. A paid model answers only when every free one is busy, resting or at its daily limit.'],
    ['paid_first', 'Paid first, free as backup', 'Paid models answer first. Free models take over when a paid one fails or the budget is used up.'],
    ['paid_only', 'Paid only', 'Only paid models answer. When the budget is used up, visitors see the busy message.']
  ];
  function modeName(m) { var x = MODE_TEXT.filter(function (t) { return t[0] === m; })[0]; return x ? x[1] : 'Free only'; }
  var PROVIDER_NOTES = {
    perplexity: 'Answers may cite outside sources: Perplexity can mix web search results into replies.',
    sambanova: 'SambaNova marks its models "Preview": they may be removed at short notice.'
  };
  var GEO_NOTE = "Used only for visitors outside the EEA, the UK and Switzerland, and only when the visitor's country is known (see AI mode → Visitor country).";
  var MODEL_ID = /^[A-Za-z0-9._:\/@\-]{1,120}$/;
  var CRED_NAMES = { key: 'API key', account: 'Account ID', endpoint: 'Azure endpoint', base_url: 'Base URL' };
  var CRED_PLACEHOLDER = { endpoint: 'https://my-resource.openai.azure.com', base_url: 'https://llm.example.com/v1/' };

  function newTab() { return h('span', { class: 'ya-sr', text: ' (opens in a new tab)' }); }
  function extA(url, text) {
    var u = safeHref(url);
    return u ? h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', class: 'ya-ext' }, text, icon('ext'), newTab()) : null;
  }
  /** "US$0.000375" with the AED value below. */
  function moneyEl(usd) {
    return h('span', { class: 'ya-money' }, h('span', { text: formatUsd(usd) }), h('span', { class: 'ya-aed', text: '≈ ' + formatAed(usd) }));
  }
  function priceText(p) {
    return isPlain(p) ? formatUsd(p.input).replace('US$', '$') + ' / ' + formatUsd(p.output).replace('US$', '$') : '–';
  }

  function screenKeys(main, arg, alive) {
    main.appendChild(pageHead('AI providers', 'Free providers come first. Paid ones are optional: they use your own key, are billed to your account, and are only called in a paid AI mode, within your monthly budget.'));
    var box = h('div', { class: 'ya-stack' });
    main.appendChild(box);
    load(box, function () { return Promise.all([api('GET', 'keys'), api('GET', 'ai')]); }, function (r) {
      var d = r[0], ai = r[1];
      var mode = typeof d.mode === 'string' ? d.mode : 'free_only';
      var m = MODE_TEXT.filter(function (t) { return t[0] === mode; })[0] || MODE_TEXT[0];
      box.appendChild(h('p', { class: 'ya-banner ' + (mode === 'free_only' ? 'ya-ok' : 'ya-warn') },
        h('strong', { text: 'AI mode: ' + m[1] + '. ' }), m[2] + ' ', h('a', { href: '#/ai', text: 'Change the AI mode' }), '.'));
      var ps = (Array.isArray(d.providers) ? d.providers : []).slice();
      if (!ps.length) { box.appendChild(emptyEl('No AI providers are available.')); return; }
      // Free providers first (stable)
      ps = ps.filter(function (p) { return (p.tags || []).indexOf('free') >= 0; }).concat(ps.filter(function (p) { return (p.tags || []).indexOf('free') < 0; }));
      var ctx = { locked: Array.isArray(ai.locked) ? ai.locked : [], ai: ai };
      var gallery = h('div', { class: 'ya-gallery' });
      ps.forEach(function (p) { gallery.appendChild(providerCard(p, ctx)); });
      box.appendChild(gallery);
    }, alive);
  }

  function providerCard(p, ctx) {
    var label = String(p.label || p.provider);
    var tags = Array.isArray(p.tags) ? p.tags : [];
    var paid = tags.indexOf('paid') >= 0;
    var result = h('p', { class: 'ya-status', role: 'status', 'aria-live': 'polite' });
    var creds = Array.isArray(p.credentials) ? p.credentials : [];
    var choose = btn('Choose models', { kind: 'primary' }, function () { modelPicker(p); });
    choose.hidden = true;
    var testBtn = btn('Test', {}, function () {
      testBtn.disabled = true;
      choose.hidden = true;
      setStatus(result, 'Testing…');
      api('POST', 'keys/test', { provider: p.provider }).then(function (r) {
        var x = r.result || {};
        var msg = String(x.message || (x.ok ? 'It works.' : 'The test failed.'));
        if (x.checked_via === 'models') msg += ' Checked with the free model list: no paid call was made.';
        setStatus(result, msg, x.ok ? 'ok' : x.status === 'no_list' ? 'warn' : 'bad');
        choose.hidden = !x.ok;
      }, function (e) { if (!e.handled) setStatus(result, e.message, 'bad'); }).then(function () { refreshTest(); });
    });
    function refreshTest() {
      testBtn.disabled = !creds.every(function (c) { return c.set || c.optional; });
    }
    refreshTest();

    var badges = h('div', { class: 'ya-badges' },
      tags.indexOf('free') >= 0 ? badge('Free', 'ok') : null,
      paid ? badge('Paid', 'warn') : null,
      p.billing === 'plan' ? badge('Plan', 'info') : null,
      p.in_chain ? badge('In use', 'new') : null);
    var head = h('div', { class: 'ya-card-head' }, h('h2', { text: label }), badges);

    var notes = h('ul', { class: 'ya-notes' },
      p.limits_note ? h('li', null, h('strong', { text: 'Limits: ' }), String(p.limits_note)) : null,
      p.data_note || p.terms_url ? h('li', null, h('strong', { text: 'Your data: ' }), String(p.data_note || ''), p.terms_url ? ' ' : null, extA(p.terms_url, 'Terms')) : null,
      PROVIDER_NOTES[p.provider] ? h('li', null, h('strong', { text: 'Note: ' }), PROVIDER_NOTES[p.provider]) : null,
      Array.isArray(p.geo_restricted) && p.geo_restricted.length ? h('li', null, h('strong', { text: 'Region: ' }), GEO_NOTE) : null);

    // Plan providers are billed only on the paid plan
    var billedNow = paid && (p.billing !== 'plan' || p.plan === 'paid');
    var billed = paid ? h('p', { class: 'ya-billed', hidden: !billedNow }, h('strong', { text: 'Billed to your account. ' }), String(p.billed_note || '')) : null;
    var signup = extA(p.signup_url, tags.indexOf('free') >= 0 ? 'Get a free key' : 'Get a key');

    var plan = null;
    if (p.billing === 'plan') {
      var pst = status();
      var lockedPlan = ctx.locked.indexOf('plans.' + p.provider) >= 0;
      plan = h('div', { class: 'ya-plan' }, h('p', { class: 'ya-label', text: 'My account is on:' }),
        lockedPlan ? h('p', { class: 'ya-hint ya-lock', text: (p.plan === 'paid' ? 'Paid plan' : 'Free plan') + ". Set in your site's config." })
          : segmented('My ' + label + ' account is on', [['free', 'Free plan'], ['paid', 'Paid plan']], p.plan === 'paid' ? 'paid' : 'free', function (v) {
            var body = { plans: {} };
            body.plans[p.provider] = v;
            setStatus(pst, 'Saving…');
            api('PUT', 'ai', body).then(function () {
              if (billed) billed.hidden = v !== 'paid';
              setStatus(pst, v === 'paid' ? 'Saved. Every ' + label + ' model is now treated as paid.' : 'Saved. Only its free models are used.', 'ok');
            }, function (e) { if (!e.handled) setStatus(pst, e.message, 'bad'); });
          }), pst);
    }

    var fields = h('div', { class: 'ya-stack-s' }, creds.map(function (c, i) {
      return credentialRow(p, c, function (nc) { creds[i] = nc; refreshTest(); });
    }));
    var custom = p.provider === 'custom' ? customSettings(ctx) : null;

    return h('section', { class: 'ya-card ya-provider' + (paid && tags.indexOf('free') < 0 ? ' ya-provider-paid' : ''), 'aria-label': label }, head,
      billed, signup ? h('p', null, signup) : null, notes, plan, fields, custom, h('div', { class: 'ya-row' }, testBtn, choose, result));
  }

  /** Custom endpoint: display name and "self-hosted, no cost" (saved through PUT api/ai). */
  function customSettings(ctx) {
    var c = isPlain(ctx.ai.custom) ? ctx.ai.custom : {};
    var lockedLabel = ctx.locked.indexOf('custom.label') >= 0;
    var lockedSelf = ctx.locked.indexOf('custom.self_hosted') >= 0;
    var name = field({ label: 'Name shown in the panel and the privacy text', value: c.label || 'Custom endpoint', maxlength: 40, readOnly: lockedLabel, lockNote: "Set in your site's config." });
    var self = checkbox('Self-hosted, no cost', !!c.self_hosted, 'Tick only if this endpoint is your own server and costs nothing per call. Its models are then free and need no budget; otherwise they are paid and need a price.', lockedSelf);
    var st = status();
    var save = btn('Save', {}, function () {
      var label = name.input.value.trim();
      name.setError('');
      if (!label || label.length > 40) { name.setError('Enter 1 to 40 characters.'); name.input.focus(); return; }
      var body = { custom: {} };
      if (!lockedLabel) body.custom.label = label;
      if (!lockedSelf) body.custom.self_hosted = self.input.checked;
      save.disabled = true;
      api('PUT', 'ai', body).then(function (r) { ctx.ai = r; setStatus(st, 'Saved.', 'ok'); }, function (e) {
        if (e.handled) return;
        if (e.fields['custom.label']) name.setError(String(e.fields['custom.label']));
        setStatus(st, e.message, 'bad');
      }).then(function () { save.disabled = false; });
    });
    return h('div', { class: 'ya-cred' }, name.wrap, self.wrap, h('div', { class: 'ya-row' }, save, st));
  }

  function credentialRow(p, c, onChange) {
    var name = CRED_NAMES[c.field] || String(c.field);
    var address = c.field === 'endpoint' || c.field === 'base_url';
    var wrap = h('div', { class: 'ya-cred' });
    function render(cur) {
      var current = h('p', { class: 'ya-current' }, h('strong', { text: name + (cur.optional ? ' (optional)' : '') + ': ' }),
        cur.set ? h('code', { text: String(cur.masked || 'saved') }) : h('span', { class: 'ya-muted', text: 'not set' }),
        h('span', { class: 'ya-muted', text: ' · ' + (SOURCE_TEXT[cur.source] || '') }));
      if (cur.source === 'env' || cur.source === 'host') {
        wrap.replaceChildren(current, hint('This value comes from outside the panel, so it can\'t be changed here.'));
        return;
      }
      var st = status();
      var secret = c.field !== 'account' && !address;
      var f = (secret ? passwordField : field)({
        label: (cur.set ? 'Replace ' : address ? 'Enter ' : 'Paste ') + name.toLowerCase().replace('azure', 'Azure').replace('url', 'URL'),
        autocomplete: 'off', spellcheck: 'false', type: address ? 'url' : undefined, dir: address ? 'ltr' : undefined,
        placeholder: c.field === 'key' && p.key_prefix ? p.key_prefix + '…' : CRED_PLACEHOLDER[c.field] || '',
        hint: c.field === 'base_url' ? 'An OpenAI-compatible API (Ollama, vLLM, Together, Fireworks…). https only; a server on your own network needs ai.custom.allow_private in the site config.' : null
      });
      var save = btn('Save', { kind: 'primary' }, function () {
        var v = f.input.value.trim();
        var err = credentialError(c.field, v, p.account_pattern);
        if (!err && address && !/^https?:\/\//i.test(v)) err = 'Enter the full address, starting with https://';
        f.setError(err);
        if (err) { f.input.focus(); return; }
        save.disabled = true;
        setStatus(st, 'Saving…');
        api('PUT', 'keys', { provider: p.provider, field: c.field, value: v }).then(function (r) {
          var nc = r.credential || Object.assign({}, cur, { set: true, source: 'panel' });
          onChange(nc);
          render(nc);
          var ns = wrap.querySelector('.ya-status');
          setStatus(ns, 'Saved.' + (r.warning ? ' Note: ' + String(r.warning) : ''), r.warning ? 'warn' : 'ok');
        }, function (e) {
          save.disabled = false;
          if (e.handled) return;
          var fe = e.fields.value || e.fields[c.field] || '';
          f.setError(fe || e.message);
          setStatus(st, e.message, 'bad');
        });
      });
      var remove = cur.set ? btn('Remove', { kind: 'ghost' }, function () {
        confirmBox('Remove this ' + name.toLowerCase() + '?', 'Yuzu will stop using ' + String(p.label || p.provider) + ' until you add it again.', 'Remove').then(function (ok) {
          if (!ok) return;
          remove.disabled = true;
          api('PUT', 'keys', { provider: p.provider, field: c.field, value: '' }).then(function (r) {
            var nc = r.credential || { field: c.field, set: false, masked: '', source: 'none', optional: cur.optional };
            onChange(nc);
            render(nc);
            setStatus(wrap.querySelector('.ya-status'), 'Removed.', 'ok');
          }, function (e) { remove.disabled = false; if (!e.handled) setStatus(st, e.message, 'bad'); });
        });
      }) : null;
      f.input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
      wrap.replaceChildren(current, f.wrap, h('div', { class: 'ya-row' }, save, remove, st));
    }
    render(c);
    return wrap;
  }

  /* ---- Model picker (dialog) ---- */

  function modelPicker(p) {
    var label = String(p.label || p.provider);
    var body = h('div', { class: 'ya-stack-s ya-picker' }, loadingEl('Loading models…'));
    var dlg = openDialog({ title: 'Choose ' + label + ' models', wide: true, body: body, actions: [btn('Close', {}, function () { dlg.close(); })] });
    var open = function () { return document.contains(dlg); };
    var ai = null;
    function load2(refresh) {
      body.replaceChildren(loadingEl('Loading models…'));
      Promise.all([api('POST', 'keys/models', { provider: p.provider, refresh: !!refresh }), api('GET', 'ai')]).then(function (r) {
        if (!open()) return;
        ai = r[1];
        render(r[0]);
      }, function (e) {
        if (!open() || e.handled) return;
        body.replaceChildren(errorEl(e, function () { load2(refresh); }));
      });
    }
    function chainList() {
      return (Array.isArray(ai.chain) ? ai.chain : []).map(function (e) { return { provider: e.provider, model: e.model, enabled: e.enabled !== false }; });
    }
    /** Appends provider:model (enabled) to the stored order. */
    function addToChain(model, st) {
      var list = chainList();
      if (list.some(function (e) { return e.provider === p.provider && e.model === model; })) { setStatus(st, 'Already in the AI order.', 'ok'); return Promise.resolve(false); }
      list.push({ provider: p.provider, model: model, enabled: true });
      setStatus(st, 'Adding…');
      return api('PUT', 'ai/chain', { chain: list }).then(function (r) {
        ai.chain = r.chain;
        var w = Array.isArray(r.warnings) && r.warnings.length ? ' ' + r.warnings.map(String).join(' ') : '';
        setStatus(st, 'Added to the AI order.' + w, w ? 'warn' : 'ok');
        return true;
      }, function (e) {
        if (!e.handled) setStatus(st, e.fields['chain'] || e.message, 'bad');
        return false;
      });
    }
    function render(m) {
      body.replaceChildren();
      var items = Array.isArray(m.items) ? m.items : [];
      var assume = m.answer_assumption;
      if (m.warning) body.appendChild(h('p', { class: 'ya-notice', role: 'alert', text: String(m.warning) }));
      body.appendChild(hint((m.prices_checked ? 'Prices checked ' + m.prices_checked + ', estimates. ' : 'Prices are estimates. ') +
        '"≈ per answer" assumes about ' + formatNumber((assume || {}).input_tokens || 3500) + ' tokens in and ' + formatNumber((assume || {}).output_tokens || 500) + ' out. The provider\'s bill is what counts.'));
      if (p.provider === 'azure' || p.provider === 'custom') body.appendChild(freeTextForm(m));
      if (!items.length) {
        if (p.provider !== 'azure' && p.provider !== 'custom') body.appendChild(emptyEl('No models found.'));
        return;
      }
      var rows = h('tbody');
      var shown = h('p', { class: 'ya-hint', role: 'status', 'aria-live': 'polite' });
      function fill(q) {
        q = String(q || '').toLowerCase();
        var match = items.filter(function (it) { return !q || String(it.id).toLowerCase().indexOf(q) >= 0 || String(it.label || '').toLowerCase().indexOf(q) >= 0; });
        rows.replaceChildren();
        match.slice(0, 100).forEach(function (it) { rows.appendChild(modelRow(it, assume)); });
        shown.textContent = match.length > 100 ? 'Showing 100 of ' + match.length + ' models. Search to narrow the list.' : match.length + (match.length === 1 ? ' model' : ' models');
      }
      var top = h('div', { class: 'ya-toolbar' }, searchBox('Search models', '', fill),
        m.source === 'provider' ? btn('Reload list', { kind: 'small' }, function () { load2(true); }) : null);
      body.appendChild(top);
      body.appendChild(h('div', { class: 'ya-table-wrap' }, h('table', { class: 'ya-table ya-models' },
        h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Model' }), h('th', { scope: 'col', class: 'ya-num', text: 'In / out per 1M (US$)' }),
          h('th', { scope: 'col', class: 'ya-num', text: '≈ per answer' }), h('th', { scope: 'col' }, h('span', { class: 'ya-sr', text: 'Add' })))),
        rows)));
      body.appendChild(shown);
      fill('');
    }
    function modelRow(it, assume) {
      var st = h('span', { class: 'ya-status', role: 'status', 'aria-live': 'polite' });
      var est = it.est_answer_usd != null ? +it.est_answer_usd : answerCost(it.price, assume);
      var can = it.billing === 'free' || (it.billing === 'paid' && it.price);
      var add = btn(it.in_chain ? 'In AI order' : 'Add to AI order', { kind: 'small', disabled: !can || it.in_chain, aria: 'Add ' + String(it.label || it.id) + ' to the AI order' }, function () {
        add.disabled = true;
        addToChain(String(it.id), st).then(function (ok) { if (ok) add.textContent = 'In AI order'; else add.disabled = false; });
      });
      return h('tr', null,
        h('td', { class: 'ya-model' }, h('div', { class: 'ya-model-name' }, h('strong', { text: String(it.label || it.id) }),
          it.recommended ? badge('Recommended', 'new') : null,
          it.billing === 'free' ? badge('Free', 'ok') : it.billing === 'paid' ? badge('Paid', 'warn') : badge('Not free on your plan', 'bad')),
          h('code', { class: 'ya-url', text: String(it.id) }),
          it.note ? h('p', { class: 'ya-hint', text: String(it.note) }) : null, st),
        h('td', { class: 'ya-num', text: it.billing === 'free' ? 'Free' : priceText(it.price) }),
        h('td', { class: 'ya-num' }, it.billing === 'free' ? 'Free' : est != null ? moneyEl(est) : h('span', { class: 'ya-muted', text: 'No price' })),
        h('td', null, add));
    }
    /** Azure deployment / custom model: typed id and the owner's prices (ai.prices). */
    function freeTextForm(m) {
      var azure = p.provider === 'azure';
      var selfHosted = !azure && !!(isPlain(ai.custom) && ai.custom.self_hosted);
      var id = field({ label: azure ? 'Deployment name' : 'Model id', placeholder: azure ? 'my-gpt-deploy' : 'llama3.3:70b', spellcheck: 'false', dir: 'ltr',
        hint: azure ? 'The name you gave the deployment in Azure AI Foundry.' : 'As your server names it.' });
      var pin = field({ label: 'Input price', type: 'number', min: 0, max: 1000, inputmode: 'decimal', hint: 'US$ per 1M tokens' });
      var pout = field({ label: 'Output price', type: 'number', min: 0, max: 1000, inputmode: 'decimal', hint: 'US$ per 1M tokens' });
      pin.input.step = '0.0001';
      pout.input.step = '0.0001';
      var est = h('p', { class: 'ya-hint', role: 'status', 'aria-live': 'polite' });
      function update() {
        var c = answerCost({ input: parseFloat(pin.input.value), output: parseFloat(pout.input.value) }, m.answer_assumption);
        est.textContent = c != null ? '≈ ' + formatUsd(c) + ' (' + formatAed(c) + ') per answer' : '';
      }
      pin.input.addEventListener('input', update);
      pout.input.addEventListener('input', update);
      var basedOn = null;
      if (azure && Array.isArray(m.based_on) && m.based_on.length) {
        basedOn = field({ label: 'Based on', type: 'select', optional: true, hint: 'Fills in the OpenAI price list for that model; check your Azure price.',
          options: [['', 'Choose an OpenAI model…']].concat(m.based_on.map(function (b) { return [String(b.id), String(b.label || b.id)]; })) });
        basedOn.input.addEventListener('change', function () {
          var b = m.based_on.filter(function (x) { return x.id === basedOn.input.value; })[0];
          if (b && b.price) { pin.input.value = String(b.price.input); pout.input.value = String(b.price.output); update(); }
        });
      }
      var self = null;
      if (!azure) {
        self = checkbox('Self-hosted, no cost', selfHosted, 'Your own server: no price needed and no budget used.');
        self.input.addEventListener('change', function () {
          prices.hidden = self.input.checked;
          api('PUT', 'ai', { custom: { self_hosted: self.input.checked } }).then(function (r) { ai = r; setStatus(st, 'Saved.', 'ok'); }, function (e) { if (!e.handled) setStatus(st, e.message, 'bad'); });
        });
      }
      var prices = h('div', null, basedOn ? basedOn.wrap : null, h('div', { class: 'ya-cols' }, pin.wrap, pout.wrap), est);
      prices.hidden = selfHosted;
      var st = status();
      var addBtn = btn('Add to AI order', { kind: 'primary' }, function () {
        [id, pin, pout].forEach(function (f) { f.setError(''); });
        var model = id.input.value.trim();
        if (!MODEL_ID.test(model)) { id.setError('Use letters, digits and . _ : / @ - (at most 120).'); id.input.focus(); return; }
        var free = self && self.input.checked;
        var first = Promise.resolve(true);
        if (!free) {
          var bad = null;
          [pin, pout].forEach(function (f) {
            var v = f.input.value.trim();
            if (v === '' || !isFinite(+v) || +v < 0 || +v > 1000 || !/^\d+(\.\d{1,4})?$/.test(v)) { f.setError('Enter US$ from 0 to 1000 (at most 4 decimals).'); bad = bad || f; }
          });
          if (bad) { bad.input.focus(); return; }
          var b = { prices: {} };
          b.prices[p.provider + ':' + model] = { input: +pin.input.value, output: +pout.input.value };
          first = api('PUT', 'ai', b).then(function (r) { ai = Object.assign(ai, { prices: r.prices }); return true; }, function (e) {
            if (!e.handled) setStatus(st, e.message, 'bad');
            Object.keys(e.fields || {}).forEach(function (k) { if (/\.input$/.test(k)) pin.setError(String(e.fields[k])); else if (/\.output$/.test(k)) pout.setError(String(e.fields[k])); else id.setError(String(e.fields[k])); });
            return false;
          });
        }
        addBtn.disabled = true;
        first.then(function (ok) { return ok ? addToChain(model, st) : false; }).then(function () { addBtn.disabled = false; });
      });
      return h('div', { class: 'ya-card ya-subcard' }, h('p', { class: 'ya-label', text: azure ? 'Add a deployment' : 'Add a model' }), id.wrap, self ? self.wrap : null, prices, h('div', { class: 'ya-row' }, addBtn, st));
    }
    load2(false);
  }

  /* ==== AI mode (#/ai) ==== */

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** "2027-01-01 04:00 Asia/Dubai" -> "1 Jan, 04:00 Dubai time"; falls back to the UTC time. */
  function resetText(local, utc) {
    var m = /^(\d{4})-(\d\d)-(\d\d) (\d\d:\d\d) (\S+)$/.exec(String(local || ''));
    if (m) {
      var city = m[5].split('/').pop().replace(/_/g, ' ');
      return (+m[3]) + ' ' + MONTHS[+m[2] - 1] + ', ' + m[4] + ' ' + (city === 'UTC' ? 'UTC' : city + ' time');
    }
    var d = parseUtc(utc);
    return d ? d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ', 00:00 UTC' : '';
  }
  function resetDay(local, utc) { return resetText(local, utc).split(',')[0]; }

  /** Spent / monthly meter with USD and AED; `b` has spent_usd, budget_usd (or monthly_usd), percent, state, resets_*. */
  function budgetBar(b) {
    var s = budgetState(b);
    var total = b.budget_usd != null ? b.budget_usd : b.monthly_usd;
    var fill = h('span', { class: 'ya-meter-fill ya-' + s.tone });
    fill.style.width = s.pct + '%';
    return h('div', { class: 'ya-budget' },
      h('div', { class: 'ya-budget-head' }, h('strong', { class: 'ya-budget-v', text: formatUsd(b.spent_usd) + ' of ' + formatUsd(total) }), badge(s.label, s.tone === 'muted' ? null : s.tone)),
      h('span', { class: 'ya-meter ya-meter-l', role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(s.pct)), 'aria-label': 'AI budget used this month' }, fill),
      h('p', { class: 'ya-muted', text: formatUsd(b.spent_usd) + ' of ' + formatUsd(total) + ' this month (≈ ' + formatAed(b.spent_usd) + ' of ' + formatAed(total).replace('AED ', '') + '). Resets ' + resetText(b.resets_local, b.resets_at) + '.' }));
  }

  /** Warning / stopped / missing confirmation banners for a budget block. */
  function budgetBanners(b, mode, confirmed) {
    var out = [];
    var paid = PAID_MODES.indexOf(mode) >= 0;
    if (paid && confirmed === false) {
      out.push(h('p', { class: 'ya-banner ya-warn' }, 'Paid AI is chosen but not confirmed for this budget, so paid models are paused. ', h('a', { href: '#/ai', text: 'Confirm it in AI mode' }), '.'));
    }
    if (b.state === 'warning') out.push(h('p', { class: 'ya-banner ya-warn', text: "You've used " + Math.round(+b.percent || 0) + "% of this month's AI budget." }));
    if (b.state === 'stopped') {
      out.push(h('p', { class: 'ya-banner ya-bad', text: 'Paid AI is paused until ' + resetDay(b.resets_local, b.resets_at) + (mode === 'paid_only' ? ': visitors see the busy message.' : ': Yuzu is using free models.') }));
    }
    return out;
  }

  function screenAi(main, arg, alive) {
    main.appendChild(pageHead('AI mode', 'Whether Yuzu may use paid AI, your monthly budget, the order of the models and where the visitor\'s country comes from.'));
    var box = h('div', { class: 'ya-stack' });
    main.appendChild(box);
    function render(d) {
      box.replaceChildren();
      var b = d.status || {};
      budgetBanners(b, d.mode, d.budget ? d.budget.confirmed : true).forEach(function (x) { box.appendChild(x); });
      box.appendChild(modeCard(d, render));
      box.appendChild(orderCard(d));
      box.appendChild(geoCard(d));
    }
    load(box, function () { return api('GET', 'ai'); }, render, alive);
  }

  function modeCard(d, rerender) {
    var locked = Array.isArray(d.locked) ? d.locked : [];
    var lockedMode = locked.indexOf('mode') >= 0;
    var lockedBudget = locked.indexOf('budget.monthly_usd') >= 0;
    var lockedEmail = locked.indexOf('budget.notify_email') >= 0;
    var budget = isPlain(d.budget) ? d.budget : {};
    var before = { mode: d.mode, confirmed: !!budget.confirmed, confirmed_budget_usd: +budget.confirmed_budget_usd || 0, host_confirmed: !!budget.host_confirmed };
    var name = uid('mode');
    var radios = {};
    var list = h('div', { class: 'ya-modes', role: 'radiogroup', 'aria-label': 'AI mode' }, MODE_TEXT.map(function (m) {
      var id = uid('m');
      var r = h('input', { type: 'radio', name: name, id: id, value: m[0], checked: m[0] === d.mode, disabled: lockedMode });
      radios[m[0]] = r;
      r.addEventListener('change', update);
      return h('label', { class: 'ya-mode', for: id }, r, h('span', { class: 'ya-mode-text' }, h('strong', { text: m[1] }), h('span', { class: 'ya-hint', text: m[2] })));
    }));
    var money = field({ label: 'Monthly budget (US$)', type: 'number', min: 0, max: 10000, inputmode: 'decimal', value: budget.monthly_usd != null ? String(budget.monthly_usd) : '0', readOnly: lockedBudget, lockNote: "Set in your site's config.",
      hint: 'Yuzu stops paid AI when its estimate reaches this amount in a calendar month (UTC).' });
    money.input.step = '0.01';
    var aedNote = h('p', { class: 'ya-hint ya-aed-live', role: 'status', 'aria-live': 'polite' });
    money.wrap.insertBefore(aedNote, money.wrap.querySelector('.ya-field-err'));
    var email = field({ label: 'Email for budget warnings', optional: true, type: 'email', inputmode: 'email', value: budget.notify_email || '', placeholder: d.lead_email || 'owner@example.com', readOnly: lockedEmail, lockNote: "Set in your site's config.",
      hint: 'At 80% and when paid AI pauses. Empty: the lead notification email is used.' });
    var cb = checkbox('', false);
    var cbText = cb.wrap.querySelector('label span');
    var paidSec = h('div', { class: 'ya-stack-s ya-paid-sec' }, h('div', { class: 'ya-cols' }, money.wrap, email.wrap), cb.wrap,
      h('p', { class: 'ya-notice', text: String(d.advice || '') }));
    var st = status();
    var save = btn('Save', { kind: 'primary' }, onSave);
    function chosen() { var m = d.mode; Object.keys(radios).forEach(function (k) { if (radios[k].checked) m = k; }); return m; }
    function after() { return { mode: chosen(), monthly_usd: parseFloat(money.input.value) || 0 }; }
    function update() {
      var a = after();
      var paid = PAID_MODES.indexOf(a.mode) >= 0;
      paidSec.hidden = !paid;
      aedNote.textContent = '≈ ' + formatAed(a.monthly_usd) + ' a month';
      var need = needsConfirm(before, a);
      cb.wrap.hidden = !need;
      cbText.textContent = 'I understand that paid AI is billed to my own provider accounts, that Yuzu\'s costs are estimates, and that Yuzu stops paid AI when its estimate reaches ' + formatUsd(a.monthly_usd) + ' this month (UTC).';
      save.disabled = need && !cb.input.checked;
    }
    cb.input.addEventListener('change', update);
    money.input.addEventListener('input', update);
    function onSave() {
      [money, email].forEach(function (f) { f.setError(''); });
      cb.setError('');
      var a = after();
      var body = {};
      if (!lockedMode && a.mode !== d.mode) body.mode = a.mode;
      var paid = PAID_MODES.indexOf(a.mode) >= 0;
      if (paid) {
        var raw = money.input.value.trim();
        if (!lockedBudget && (raw === '' || !/^\d+(\.\d{1,2})?$/.test(raw) || +raw > 10000)) { money.setError('Enter US$ from 0 to 10000 (at most 2 decimals).'); money.input.focus(); return; }
        if (+raw <= 0) { money.setError('Set a monthly budget above 0 to use paid AI.'); money.input.focus(); return; }
        if (!lockedBudget && +raw !== +budget.monthly_usd) body.budget = { monthly_usd: +raw };
        var em = email.input.value.trim();
        if (!lockedEmail && em !== (budget.notify_email || '')) {
          if (em && !isEmail(em)) { email.setError('Enter one email address, like owner@example.com, or leave it empty.'); email.input.focus(); return; }
          body.budget = Object.assign(body.budget || {}, { notify_email: em });
        }
      }
      if (needsConfirm(before, a)) {
        if (!cb.input.checked) { cb.setError('Tick the box to confirm.'); return; }
        body.confirm = true;
      }
      if (!Object.keys(body).length) { setStatus(st, 'Nothing to save.'); return; }
      save.disabled = true;
      setStatus(st, 'Saving…');
      api('PUT', 'ai', body).then(function (r) { flash('AI mode saved.', 'ok'); rerender(r); }, function (e) {
        save.disabled = false;
        if (e.handled) return;
        if (e.fields['budget.monthly_usd']) money.setError(String(e.fields['budget.monthly_usd']));
        if (e.fields['budget.notify_email']) email.setError(String(e.fields['budget.notify_email']));
        if (e.fields.confirm) { cb.wrap.hidden = false; cb.setError(String(e.fields.confirm)); }
        setStatus(st, e.fields.mode ? String(e.fields.mode) : e.message, 'bad');
      });
    }
    update();
    var bar = PAID_MODES.indexOf(d.mode) >= 0 && d.status && d.status.state !== 'off' ? budgetBar(d.status) : null;
    return card('AI mode', [
      lockedMode ? h('p', { class: 'ya-hint ya-lock', text: "The AI mode is locked to Free only in your site's config." }) : null,
      bar, list, paidSec, h('div', { class: 'ya-row' }, save, st)
    ]);
  }

  /** The chain in two groups (Free, Paid) in the order the mode uses; drag or Move up / Move down. */
  function orderCard(d) {
    var list = (Array.isArray(d.chain) ? d.chain : []).map(function (e) { return Object.assign({}, e); });
    var locked = (d.locked || []).indexOf('chain') >= 0;
    var live = h('p', { class: 'ya-sr', 'aria-live': 'assertive' });
    var groupsBox = h('div', { class: 'ya-stack-s' });
    var st = status();
    var dirty = false;
    var drag = null;
    function slot(e) { return e.provider + ':' + e.model; }
    function setDirty() { dirty = true; saveBtn.disabled = false; setStatus(st, 'Unsaved changes.', 'warn'); }
    function move(g, from, to, focusKind) {
      var members = list.filter(function (e) { return entryGroup(e) === g; });
      var it = members[from];
      list = moveEntry(list, from, to, g);
      render();
      setDirty();
      live.textContent = String(it.label || slot(it)) + ' moved to position ' + (to + 1) + ' of ' + members.length + ' in ' + (g === 'paid' ? 'paid' : 'free') + ' models.';
      var row = groupsBox.querySelector('[data-slot="' + slot(it).replace(/["\\]/g, '\\$&') + '"]');
      var target = row && (row.querySelector('[data-kind="' + focusKind + '"]:not([disabled])') || row.querySelector('[data-kind]:not([disabled])'));
      if (target) target.focus();
    }
    function row(e, g, i, n) {
      var s = chainStatus(e);
      var name = String(e.label || slot(e));
      var up = h('button', { type: 'button', class: 'ya-btn ya-btn-small ya-icon-btn', 'data-kind': 'up', 'aria-label': 'Move ' + name + ' up', disabled: locked || i === 0, title: 'Move up' }, '↑');
      var down = h('button', { type: 'button', class: 'ya-btn ya-btn-small ya-icon-btn', 'data-kind': 'down', 'aria-label': 'Move ' + name + ' down', disabled: locked || i === n - 1, title: 'Move down' }, '↓');
      up.addEventListener('click', function () { move(g, i, i - 1, 'up'); });
      down.addEventListener('click', function () { move(g, i, i + 1, 'down'); });
      var sw = h('input', { type: 'checkbox', checked: e.enabled !== false, disabled: locked, 'aria-label': 'Use ' + name });
      sw.addEventListener('change', function () { e.enabled = sw.checked; setDirty(); });
      var rm = h('button', { type: 'button', class: 'ya-btn ya-btn-small ya-btn-ghost', 'data-kind': 'remove', 'aria-label': 'Remove ' + name + ' from the AI order', disabled: locked }, 'Remove');
      rm.addEventListener('click', function () {
        list = list.filter(function (x) { return x !== e; });
        render();
        setDirty();
        live.textContent = name + ' removed. Save to keep the change.';
      });
      var li = h('li', { class: 'ya-order-item' + (e.enabled === false ? ' ya-off' : ''), 'data-slot': slot(e), draggable: locked ? null : 'true' },
        h('span', { class: 'ya-drag', 'aria-hidden': 'true', title: 'Drag to reorder' }, '⋮⋮'),
        h('span', { class: 'ya-order-pos', 'aria-hidden': 'true', text: String(i + 1) }),
        h('div', { class: 'ya-order-main' },
          h('strong', { class: 'ya-order-name', text: name }),
          h('p', { class: 'ya-meta' }, e.billing === 'paid' ? badge('Paid', 'warn') : e.billing === 'refused' ? badge('Not free on your plan', 'bad') : badge('Free', 'ok'),
            badge(s.text, s.tone === 'muted' ? null : s.tone),
            e.billing === 'paid' ? h('span', { text: e.price ? priceText(e.price) + ' per 1M · ≈ ' + formatUsd(e.est_answer_usd) + ' (' + formatAed(e.est_answer_usd) + ') per answer' : 'No price set' }) : null,
            e.geo_only ? h('span', { text: 'Only for visitors outside the EEA, the UK and Switzerland' }) : null),
          e.note ? h('p', { class: 'ya-hint', text: String(e.note) }) : null),
        h('div', { class: 'ya-order-ctl' }, h('label', { class: 'ya-switch' }, sw, h('span', { text: 'Use' })), up, down, rm));
      if (!locked) {
        li.addEventListener('dragstart', function (ev) { drag = { g: g, i: i }; li.classList.add('ya-dragging'); try { ev.dataTransfer.setData('text/plain', slot(e)); ev.dataTransfer.effectAllowed = 'move'; } catch (x) { /* old browsers */ } });
        li.addEventListener('dragend', function () { li.classList.remove('ya-dragging'); drag = null; });
        li.addEventListener('dragover', function (ev) { if (drag && drag.g === g) { ev.preventDefault(); li.classList.add('ya-drop'); } });
        li.addEventListener('dragleave', function () { li.classList.remove('ya-drop'); });
        li.addEventListener('drop', function (ev) {
          ev.preventDefault();
          li.classList.remove('ya-drop');
          if (drag && drag.g === g && drag.i !== i) move(g, drag.i, i, 'up');
        });
      }
      return li;
    }
    function render() {
      groupsBox.replaceChildren();
      if (!list.length) { groupsBox.appendChild(emptyEl('No models in the AI order. Yuzu uses its built-in free list. Add models from AI providers.', h('a', { href: '#/keys', class: 'ya-btn', text: 'AI providers' }))); return; }
      var order = groupOrder(d.mode);
      var groups = order[1] ? order : [order[0], order[0] === 'free' ? 'paid' : 'free'];
      groups.forEach(function (g, k) {
        var members = list.filter(function (e) { return entryGroup(e) === g; });
        var used = k === 0 || !!order[1];
        var title = (g === 'paid' ? 'Paid models' : 'Free models') + (used ? (k === 0 ? ' · tried first' : ' · backup') : ' · not used in this mode');
        var ol = h('ol', { class: 'ya-order' + (used ? '' : ' ya-unused'), 'aria-label': g === 'paid' ? 'Paid models' : 'Free models' });
        members.forEach(function (e, i) { ol.appendChild(row(e, g, i, members.length)); });
        groupsBox.appendChild(h('div', { class: 'ya-order-group' }, h('h3', { class: 'ya-eyebrow', text: '// ' + title.toLowerCase() }),
          members.length ? ol : hint(g === 'paid' ? 'No paid models yet. Add one from AI providers → Choose models.' : 'No free models in the order.')));
      });
    }
    var saveBtn = btn('Save order', { kind: 'primary', disabled: true }, function () {
      saveBtn.disabled = true;
      setStatus(st, 'Saving…');
      api('PUT', 'ai/chain', { chain: list.map(function (e) { return { provider: e.provider, model: e.model, enabled: e.enabled !== false }; }) }).then(function (r) {
        list = (Array.isArray(r.chain) ? r.chain : []).map(function (e) { return Object.assign({}, e); });
        dirty = false;
        render();
        var w = Array.isArray(r.warnings) && r.warnings.length ? ' ' + r.warnings.map(String).join(' ') : '';
        setStatus(st, 'Saved.' + w, w ? 'warn' : 'ok');
      }, function (e) {
        saveBtn.disabled = false;
        if (!e.handled) setStatus(st, Object.keys(e.fields).map(function (k) { return String(e.fields[k]); })[0] || e.message, 'bad');
      });
    });
    var resetBtn = btn('Restore default', { kind: 'ghost', disabled: locked }, function () {
      confirmBox('Restore the default order?', 'Yuzu goes back to its built-in list of free models. Paid models you added are removed from the order (their keys stay saved).', 'Restore').then(function (ok) {
        if (!ok) return;
        api('PUT', 'ai/chain', { chain: [] }).then(function (r) {
          list = (Array.isArray(r.chain) ? r.chain : []).map(function (e) { return Object.assign({}, e); });
          dirty = false;
          saveBtn.disabled = true;
          render();
          setStatus(st, 'Default order restored.', 'ok');
        }, function (e) { if (!e.handled) setStatus(st, e.message, 'bad'); });
      });
    });
    render();
    return card('AI order', [
      hint('Within each group Yuzu tries the models from the top. Drag a model, or use the arrow buttons, to change the order; the AI mode decides which group goes first.'),
      locked ? h('p', { class: 'ya-hint ya-lock', text: "The order is set in your site's config." }) : null,
      groupsBox, live, h('div', { class: 'ya-row' }, saveBtn, resetBtn, st)
    ], { anchor: 'ya-order' });
  }

  var GEO_SOURCE = {
    host: 'Your site passes the visitor\'s country to Yuzu.',
    cloudflare: 'Cloudflare\'s CF-IPCountry header.',
    none: 'No country source is configured in Yuzu; a host plugin may still provide one.'
  };

  function geoCard(d) {
    var geo = isPlain(d.geo) ? d.geo : {};
    var locked = (d.locked || []).indexOf('geo.trust_cloudflare') >= 0;
    var cb = checkbox('Trust Cloudflare\'s country header (CF-IPCountry)', !!geo.trust_cloudflare,
      'Turn this on only if your server accepts traffic from Cloudflare alone (a firewall limited to Cloudflare\'s IP ranges, or Authenticated Origin Pulls). Otherwise anyone can fake the header. A faked header can only send that visitor\'s own question to Gemini\'s free tier.', locked);
    var st = status();
    var src = h('p', null, h('strong', { text: 'Country source now: ' }), GEO_SOURCE[geo.source] || GEO_SOURCE.none);
    cb.input.addEventListener('change', function () {
      setStatus(st, 'Saving…');
      api('PUT', 'ai', { geo: { trust_cloudflare: cb.input.checked } }).then(function (r) {
        src.replaceChildren(h('strong', { text: 'Country source now: ' }), GEO_SOURCE[(r.geo || {}).source] || GEO_SOURCE.none);
        setStatus(st, 'Saved.', 'ok');
      }, function (e) { cb.input.checked = !cb.input.checked; if (!e.handled) setStatus(st, e.message, 'bad'); });
    });
    return card('Visitor country', [
      hint('Google\'s free Gemini tier may not be used for visitors in the EEA, the UK or Switzerland. Yuzu uses it only when it knows the visitor\'s country and it is outside those regions. The country is used once and never stored or sent to an AI provider.'),
      src, cb.wrap, locked ? h('p', { class: 'ya-hint ya-lock', text: "Set in your site's config." }) : null, st
    ]);
  }

  /* ==== Assistant settings ==== */

  function screenSettings(main, arg, alive) {
    main.appendChild(pageHead('Assistant settings', 'What your assistant knows about your business, how it greets visitors and how it looks.'));
    var box = h('div');
    main.appendChild(box);
    load(box, function () {
      return api('GET', 'settings').then(function (d) {
        return isPlain(d.settings) && 'pack' in d.settings ? packs().then(function (p) { d.packs = p; return d; }) : d;
      });
    }, function (d) {
      settingsForm(box, d, alive);
      var g = /^[a-z]+$/.test(arg) && document.getElementById('ya-set-' + arg);
      if (!g) return;
      g.scrollIntoView();
      var f = g.querySelector('input:not([disabled]), select:not([disabled]), textarea');
      if (f) f.focus({ preventScroll: true });
    }, alive);
  }

  var MODES = [['optional', 'Optional'], ['required', 'Required'], ['off', 'Off (not asked)']];
  var ZONES = ['Asia/Dubai', 'Asia/Muscat', 'Asia/Riyadh', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Kuwait', 'Asia/Karachi', 'Asia/Kolkata', 'Africa/Cairo', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'UTC'];
  var NOTICE = {
    en: "Chats are stored for {n} days to improve answers. Don't share sensitive personal data.",
    ar: 'تُحفظ المحادثات لمدة {n} يومًا لتحسين الإجابات. لا تشارك بيانات شخصية حساسة.'
  };

  function settingsForm(box, d, alive) {
    var locked = Array.isArray(d.locked) ? d.locked.map(String) : [];
    var orig = flatten(isPlain(d.settings) ? d.settings : {});
    var F = {}; // path -> { get(), setError(msg), input }
    var LOCK = "Set in your site's config.";
    function isLocked(p) { return locked.indexOf(p) >= 0 || locked.some(function (l) { return p.indexOf(l + '.') === 0; }); }
    function str(p) { return orig[p] == null ? '' : String(orig[p]); }
    function has(root) { return Object.keys(orig).some(function (p) { return p === root || p.indexOf(root + '.') === 0; }); }

    function text(p, label, o) {
      o = o || {};
      var f = field(Object.assign({ label: label, value: str(p), readOnly: isLocked(p), lockNote: LOCK }, o));
      F[p] = { input: f.input, setError: f.setError, get: function () { return f.input.value.trim(); } };
      return f.wrap;
    }
    function num(p, label, min, max, hint) {
      var f = field({ label: label, type: 'number', value: str(p), min: min, max: max, hint: hint, inputmode: 'numeric', readOnly: isLocked(p), lockNote: LOCK, cls: 'ya-field-num' });
      F[p] = { input: f.input, setError: f.setError, get: function () { var v = f.input.value.trim(); return v === '' ? NaN : Number(v); } };
      return f.wrap;
    }
    function list(p, label, o) {
      var cur = Array.isArray(orig[p]) ? orig[p] : [];
      var f = field(Object.assign({ label: label, type: 'textarea', value: cur.join('\n'), readOnly: isLocked(p), lockNote: LOCK }, o || {}));
      F[p] = { input: f.input, setError: f.setError, get: function () { return lines(f.input.value); } };
      return f.wrap;
    }
    function bool(p, label, hint) {
      var f = checkbox(label, !!orig[p], isLocked(p) ? LOCK : hint, isLocked(p));
      F[p] = { input: f.input, setError: f.setError, get: function () { return f.input.checked; } };
      return f.wrap;
    }
    function sel(p, label, options, hint) {
      var f = field({ label: label, type: 'select', options: options, value: str(p), hint: hint, readOnly: isLocked(p), lockNote: LOCK });
      F[p] = { input: f.input, setError: f.setError, get: function () { return f.input.value; } };
      return f.wrap;
    }
    /** A custom control registered as setting `p`; returns its error line. mark(msg) may show the error itself (returns true). */
    function custom(p, input, get, mark) {
      var err = h('p', { class: 'ya-field-err', hidden: true });
      F[p] = { input: input, get: get, setError: function (m) { var own = mark && mark(m); err.textContent = own ? '' : m || ''; err.hidden = own || !m; } };
      return err;
    }
    function group(title, intro) {
      return h('fieldset', { class: 'ya-card ya-group', id: 'ya-set-' + title.toLowerCase().replace(/\W+/g, '-') }, h('legend', { text: title }), intro ? hint(intro) : null,
        Array.prototype.slice.call(arguments, 2));
    }

    // Business type (pack): radio cards from GET api/packs
    function packGroup() {
      var list = Array.isArray(d.packs) ? d.packs : [];
      var cur = str('pack') || 'general';
      if (!list.length) return group('Business type', null, h('p', { text: 'Current: ' + cur }), hint("The list of business types couldn't be loaded. Reload the page to change it."));
      var name = uid('pack');
      var radios = list.map(function (p) {
        var id = uid('r');
        var r = h('input', { type: 'radio', name: name, id: id, value: String(p.id), checked: String(p.id) === cur, disabled: isLocked('pack') });
        r.addEventListener('change', packHints);
        var lf = Array.isArray(p.lead_fields) ? p.lead_fields : [];
        var st = isPlain(p.starters) && Array.isArray(p.starters.en) ? p.starters.en : [];
        r.card = h('label', { for: id, class: 'ya-pack' },
          h('span', { class: 'ya-pack-head' }, r, h('strong', { text: tr(p.label) || String(p.id) }),
            isPlain(p.label) && p.label.ar ? h('span', { class: 'ya-muted', dir: 'rtl', lang: 'ar', text: String(p.label.ar) }) : null),
          p.topics ? h('span', { class: 'ya-hint', text: 'Topics: ' + clip(p.topics, 150) }) : null,
          h('span', { class: 'ya-hint', text: lf.length ? 'Lead form adds: ' + lf.map(function (f) { return tr(f.label) || f.id; }).join(', ') : 'No extra lead form fields.' }),
          st.length ? h('span', { class: 'ya-hint', text: 'Starter questions: ' + st.slice(0, 2).map(function (q) { return '“' + clip(q, 60) + '”'; }).join(' ') }) : null);
        r.pack = p;
        return r;
      });
      function picked() { return radios.filter(function (r) { return r.checked; })[0]; }
      function packHints() {
        var p = (picked() || {}).pack || {};
        var t = F['assistant.topics'], se = F['assistant.starters.en'];
        if (t) t.input.placeholder = p.topics ? 'Empty uses the pack: ' + clip(p.topics, 140) : '';
        if (se) se.input.placeholder = isPlain(p.starters) && Array.isArray(p.starters.en) ? p.starters.en.slice(0, 4).join('\n') : '';
      }
      setTimeout(packHints, 0);
      return group('Business type', 'Adds rules and lead form fields for your kind of business. Topics and starter questions you leave empty use the pack\'s.',
        h('div', { class: 'ya-packs', role: 'radiogroup', 'aria-label': 'Business type' }, radios.map(function (r) { return r.card; })),
        isLocked('pack') ? hint(LOCK) : null,
        custom('pack', radios[0], function () { var r = picked(); return r ? r.value : cur; }));
    }

    // Leads, with a "Send test" for the saved email/webhook
    function leadsGroup() {
      var st = status();
      var test = btn('Send a test lead', {}, function () {
        test.disabled = true;
        setStatus(st, 'Sending…');
        api('POST', 'leads/test-notify', {}).then(function (r) {
          var parts = [['Email', r.email], ['Webhook', r.webhook]].map(function (x) {
            var v = String(x[1] || 'off');
            return x[0] + ': ' + (v === 'off' ? 'not set' : v);
          });
          var bad = /failed/.test(r.email + ' ' + r.webhook);
          var none = r.email === 'off' && r.webhook === 'off';
          setStatus(st, none ? 'Nothing to send: add an email or a webhook URL and save first.' : parts.join(' · ') + '.', bad ? 'bad' : none ? 'warn' : 'ok');
        }, function (e) { if (!e.handled) setStatus(st, e.message, 'bad'); }).then(function () { test.disabled = false; });
      });
      return group('Leads', 'When a visitor asks for a viewing, a callback or a quote, the assistant offers a short form. Name and mobile number are always asked; your business type adds its own fields.',
        bool('leads.enabled', 'Offer the lead form'),
        h('div', { class: 'ya-cols' }, sel('leads.fields.email', 'Email field', MODES), sel('leads.fields.message', 'Message field', MODES)),
        bool('leads.offer_on_no_info', "Also offer it when the assistant can't answer"),
        text('leads.notify_email', 'Email new leads to', { type: 'email', optional: true, placeholder: 'sales@example.com', inputmode: 'email', maxlength: 190, spellcheck: 'false' }),
        text('leads.webhook_url', 'Webhook URL', { optional: true, placeholder: 'https://example.com/hooks/yuzu', inputmode: 'url', spellcheck: 'false',
          hint: 'https:// only. Each new lead is POSTed as JSON with X-Yuzu-Timestamp, X-Yuzu-Delivery and X-Yuzu-Signature: t=…,v1=… (an HMAC of timestamp.delivery.body), so your server can check it came from Yuzu and is not a replay.' }),
        h('div', { class: 'ya-row' }, test, st), hint('The test uses the saved settings, with made-up visitor details.'));
    }

    // Working hours: week grid, closed dates, closed note
    function hoursGroup() {
      var ro = isLocked('hours.week');
      var wk = isPlain(orig['hours.week']) ? orig['hours.week'] : {};
      var state = {};
      var rows = {};
      DAYS.forEach(function (day, i) {
        state[day] = (Array.isArray(wk[day]) ? wk[day] : []).filter(Array.isArray).map(function (r) { return [String(r[0] || ''), String(r[1] || '')]; });
        var name = DAY_NAMES[i];
        var rbox = h('div', { class: 'ya-ranges' });
        var err = h('p', { class: 'ya-field-err', hidden: true });
        var cb = h('input', { type: 'checkbox', checked: !state[day].length, disabled: ro });
        cb.addEventListener('change', function () { state[day] = cb.checked ? [] : [['09:00', '18:00']]; draw(day); });
        rows[day] = { cb: cb, rbox: rbox, err: err, name: name };
        rows[day].el = h('div', { class: 'ya-day', role: 'group', 'aria-label': name },
          h('span', { class: 'ya-day-name', text: name }), h('label', { class: 'ya-radio' }, cb, h('span', { text: 'Closed' })), rbox, err);
        draw(day);
      });
      function time(v, label, set) {
        var t = h('input', { type: 'time', step: 60, 'aria-label': label, disabled: ro, required: true });
        t.value = v;
        t.addEventListener('input', function () { set(t.value); });
        return t;
      }
      function draw(day, focus) {
        var r = rows[day], list = state[day];
        r.cb.checked = !list.length;
        r.rbox.replaceChildren();
        if (!list.length) { r.rbox.appendChild(h('span', { class: 'ya-muted', text: 'Closed all day' })); return; }
        list.forEach(function (rg, k) {
          var nth = k ? ' (second range)' : '';
          r.rbox.appendChild(h('span', { class: 'ya-range' },
            time(rg[0], r.name + ' opens' + nth, function (v) { rg[0] = v; }), h('span', { 'aria-hidden': 'true', text: '–' }),
            time(rg[1], r.name + ' closes' + nth, function (v) { rg[1] = v; }),
            k && !ro ? h('button', { type: 'button', class: 'ya-btn ya-btn-ghost ya-icon-btn', 'aria-label': 'Remove the second range on ' + r.name, onclick: function () { list.splice(1, 1); draw(day, 'add'); } }, icon('x')) : null));
        });
        if (list.length < 2 && !ro) {
          r.rbox.appendChild(btn('Add a break', { kind: 'small', aria: 'Add a second time range on ' + r.name }, function () {
            var a = list[0];
            if (a[0] < '13:00' && a[1] > '14:00') { list.push(['14:00', a[1]]); a[1] = '13:00'; } else list.push(['', '']);
            draw(day, 'time');
          }));
        }
        if (focus) {
          var f = r.rbox.querySelector(focus === 'add' ? 'button' : '.ya-range:last-of-type input');
          if (f) f.focus();
        }
      }
      function mark(m) {
        var errs = m ? hoursErrors(state) : {};
        DAYS.forEach(function (day) {
          var r = rows[day];
          r.err.textContent = errs[day] || '';
          r.err.hidden = !errs[day];
          r.rbox.querySelectorAll('input').forEach(function (t) { if (errs[day]) t.setAttribute('aria-invalid', 'true'); else t.removeAttribute('aria-invalid'); });
        });
        return Object.keys(errs).length > 0;
      }
      var weekErr = custom('hours.week', rows.mon.cb, function () { var o = {}; DAYS.forEach(function (day) { o[day] = state[day].map(function (r) { return r.slice(); }); }); return o; }, mark);
      var copy = ro ? null : btn('Copy Monday to weekdays', { kind: 'small' }, function () {
        ['tue', 'wed', 'thu', 'fri'].forEach(function (day) { state[day] = state.mon.map(function (r) { return r.slice(); }); draw(day); });
        flash('Monday\'s hours copied to Tuesday–Friday.');
      });

      // closed dates
      var dates = Array.isArray(orig['hours.closed_dates']) ? orig['hours.closed_dates'].map(String) : [];
      var dro = isLocked('hours.closed_dates');
      var chips = h('ul', { class: 'ya-chips', 'aria-label': 'Closed dates' });
      var dIn = h('input', { type: 'date', 'aria-label': 'Date to add', disabled: dro });
      var dErr;
      function drawDates() {
        chips.replaceChildren();
        if (!dates.length) chips.appendChild(h('li', { class: 'ya-muted', text: 'No closed dates.' }));
        dates.forEach(function (x, i) {
          var dt = parseUtc(x);
          var label = dt ? dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : x;
          chips.appendChild(h('li', { class: 'ya-chip' }, h('time', { datetime: x, text: label }),
            dro ? null : h('button', { type: 'button', 'aria-label': 'Remove ' + label, onclick: function () { dates.splice(i, 1); drawDates(); dIn.focus(); } }, icon('x'))));
        });
      }
      drawDates();
      var addDate = btn('Add date', { kind: 'small', disabled: dro }, function () {
        var v = dIn.value;
        var e = !v ? 'Pick a date first.' : dates.indexOf(v) >= 0 ? 'That date is already in the list.' : dates.length >= 60 ? 'Use at most 60 dates.' : closedDatesError([v]);
        F['hours.closed_dates'].setError(e);
        if (e) { dIn.focus(); return; }
        dates.push(v);
        dates.sort();
        dIn.value = '';
        drawDates();
      });
      dIn.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addDate.click(); } });
      dErr = custom('hours.closed_dates', dIn, function () { return dates.slice(); });

      var tz = text('hours.timezone', 'Time zone', { hint: 'Pick one or type any time zone, like Asia/Dubai.', spellcheck: 'false', extra: h('datalist', { id: 'ya-zones' }, ZONES.map(function (z) { return h('option', { value: z }); })) });
      F['hours.timezone'].input.setAttribute('list', 'ya-zones');

      return group('Working hours', 'Outside these hours the assistant still answers, and tells visitors when the team will reply.',
        bool('hours.enabled', 'Use working hours', 'When off, Yuzu treats you as always open.'),
        tz,
        h('div', { class: 'ya-blk' }, h('p', { class: 'ya-label', text: 'Opening times' }),
          hint('In the time zone above. Up to 2 ranges a day. The UAE weekend is Saturday and Sunday by default.'),
          h('div', { class: 'ya-week' }, DAYS.map(function (day) { return rows[day].el; })), copy, ro ? hint(LOCK) : null, weekErr),
        h('div', { class: 'ya-blk' }, h('p', { class: 'ya-label', text: 'Closed dates' }), hint('Public holidays and other days off, like National Day.'),
          chips, h('div', { class: 'ya-row' }, dIn, addDate), dErr),
        h('div', { class: 'ya-cols' },
          text('hours.closed_note.en', 'Note when closed (English)', { type: 'textarea', rows: 2, optional: true, maxlength: 400, placeholder: 'e.g. We reply first thing in the morning.' }),
          text('hours.closed_note.ar', 'Note when closed (Arabic)', { type: 'textarea', rows: 2, optional: true, maxlength: 400, dir: 'rtl' })));
    }

    function privacyGroup() {
      var n = +orig['retention.chat_days'] || 30;
      var hasP = has('privacy');
      return group('Privacy', null,
        hasP ? bool('privacy.require_consent', 'Ask visitors to agree before they chat', 'Shows the notice below with an "I agree" button first.') : null,
        hasP ? h('div', { class: 'ya-cols' },
          text('privacy.notice.en', 'Chat notice (English)', { type: 'textarea', rows: 3, optional: true, maxlength: 400, placeholder: NOTICE.en.replace('{n}', n), hint: 'Leave empty to use the text shown.' }),
          text('privacy.notice.ar', 'Chat notice (Arabic)', { type: 'textarea', rows: 3, optional: true, maxlength: 400, dir: 'rtl', placeholder: NOTICE.ar.replace('{n}', n), hint: 'Leave empty to use the text shown.' })) : null,
        hasP ? text('privacy.policy_url', 'Privacy policy page', { optional: true, placeholder: 'https://example.com/privacy', inputmode: 'url', hint: 'Linked from the consent line under the lead form.' }) : null,
        h('div', { class: 'ya-cols' },
          num('retention.chat_days', 'Keep chats for (days)', 1, 365, 'Older chats are deleted automatically.'),
          has('retention.lead_days') ? num('retention.lead_days', 'Keep leads for (days)', 1, 1095, 'Up to 3 years.') : null),
        list('allowed_origins', 'Other websites allowed to use this assistant', { optional: true, rows: 3, placeholder: 'https://www.example.com', hint: 'One per line, like https://shop.example.com (no paths). Leave empty to allow only your website.', spellcheck: 'false' }));
    }

    // WhatsApp with a live preview of the stored link
    var waPreview = h('p', { class: 'ya-hint', 'aria-live': 'polite' });
    var waWrap = text('assistant.whatsapp', 'WhatsApp number', { optional: true, placeholder: '+971 50 123 4567', hint: 'Your business number with the country code. Visitors can tap to message you.', inputmode: 'tel', extra: waPreview });
    function updateWa() {
      var r = normalizeWhatsapp(F['assistant.whatsapp'].input.value);
      waPreview.textContent = r.ok ? (r.value ? 'Visitors will open ' + r.value : '') : '';
    }
    F['assistant.whatsapp'].input.addEventListener('input', updateWa);
    updateWa();

    // Colour: picker + text, kept in sync
    var colorLocked = isLocked('assistant.color');
    var colorVal = /^#[0-9a-f]{6}$/i.test(str('assistant.color')) ? str('assistant.color') : '#FACC15';
    var colorText = field({ label: 'Main colour', value: str('assistant.color') || colorVal, readOnly: colorLocked, lockNote: LOCK, hint: 'Pick a colour or type one like #FACC15.', spellcheck: 'false', cls: 'ya-field-color',
      wrapInput: function (input) {
        var picker = h('input', { type: 'color', value: colorVal, 'aria-label': 'Colour picker', disabled: colorLocked });
        picker.addEventListener('input', function () { input.value = picker.value; });
        input.addEventListener('input', function () { if (/^#[0-9a-f]{6}$/i.test(input.value.trim())) picker.value = input.value.trim().toLowerCase(); });
        return h('div', { class: 'ya-color' }, picker, input);
      } });
    F['assistant.color'] = { input: colorText.input, setError: colorText.setError, get: function () { return colorText.input.value.trim(); } };

    // Radio groups (button position, theme)
    function radioField(path, legend, options, fallback) {
      var name = uid('rg');
      var err = h('p', { class: 'ya-field-err', hidden: true });
      var radios = options.map(function (o) {
        var id = uid('r');
        var r = h('input', { type: 'radio', name: name, id: id, value: o[0], checked: (orig[path] || fallback) === o[0], disabled: isLocked(path) });
        return { r: r, el: h('label', { for: id, class: 'ya-radio' }, r, h('span', { text: o[1] })) };
      });
      F[path] = {
        input: radios[0].r,
        setError: function (m) { err.textContent = m || ''; err.hidden = !m; },
        get: function () { var v = fallback; radios.forEach(function (x) { if (x.r.checked) v = x.r.value; }); return v; }
      };
      return h('fieldset', { class: 'ya-field ya-plain' }, h('legend', { text: legend }), h('div', { class: 'ya-row' }, radios.map(function (x) { return x.el; })),
        isLocked(path) ? h('p', { class: 'ya-hint ya-lock', text: LOCK }) : null, err);
    }
    var posField = radioField('assistant.position', 'Button position', [['right', 'Bottom right'], ['left', 'Bottom left']], 'right');
    var themeField = radioField('assistant.theme', 'Chat theme', [['auto', 'Match the visitor'], ['light', 'Always light'], ['dark', 'Always dark']], 'auto');

    var st = status();
    var saveBtn = btn('Save changes', { submit: true, kind: 'primary' });
    var form = h('form', { class: 'ya-settings', novalidate: true },
      group('Status', null, bool('enabled', 'The assistant is on', 'When off, the chat button is hidden on your website.')),
      group('Your business', 'The assistant uses this to introduce itself and stay on topic.',
        text('site.name', 'Business name', { maxlength: 80 }),
        text('site.url', 'Website address', { placeholder: 'https://example.com', inputmode: 'url', hint: 'Yuzu reads the pages of this website to answer questions.' }),
        text('site.description', 'What you do', { type: 'textarea', optional: true, maxlength: 500, placeholder: 'e.g. A real-estate agency in Dubai Marina for rentals and sales.' })),
      has('pack') ? packGroup() : null,
      group('Assistant', null,
        text('assistant.name', 'Assistant name', { maxlength: 80, hint: 'Shown at the top of the chat.' }),
        text('assistant.topics', 'Topics it can help with', { type: 'textarea', optional: true, maxlength: 500, placeholder: 'e.g. Properties for sale and rent, viewings, service charges.' }),
        text('assistant.extra_scope', 'Extra instructions', { type: 'textarea', optional: true, maxlength: 500, hint: 'Anything else it should know or do, in plain words.' })),
      group('Greeting and starter questions', 'Shown when a visitor opens the chat. Arabic is used for Arabic-speaking visitors.',
        h('div', { class: 'ya-cols' },
          h('div', null, text('assistant.greeting.en', 'Greeting (English)', { type: 'textarea', rows: 2, optional: true, maxlength: 300 }),
            list('assistant.starters.en', 'Starter questions (English)', { optional: true, rows: 4, hint: 'One per line, up to 4.' })),
          h('div', null, text('assistant.greeting.ar', 'Greeting (Arabic)', { type: 'textarea', rows: 2, optional: true, maxlength: 300, dir: 'rtl' }),
            list('assistant.starters.ar', 'Starter questions (Arabic)', { optional: true, rows: 4, hint: 'One per line, up to 4.', dir: 'rtl' })))),
      group('Hand-off to a person', 'When the assistant can\'t help, it offers these.',
        waWrap,
        text('assistant.contact_url', 'Contact page', { optional: true, placeholder: 'https://example.com/contact', inputmode: 'url' })),
      has('leads') ? leadsGroup() : null,
      has('hours') ? hoursGroup() : null,
      group('Look', null, colorText.wrap, posField, themeField, bool('assistant.branding', 'Show "Powered by Yuzu AI"')),
      group('Limits', 'Protects your free AI quota from abuse. The defaults suit most sites.',
        h('div', { class: 'ya-cols ya-cols-4' },
          num('limits.per_ip_hour', 'Messages per visitor per hour', 1, 500),
          num('limits.per_ip_day', 'Messages per visitor per day', 1, 5000),
          num('limits.per_conversation', 'Messages per conversation', 2, 200),
          num('limits.max_input_chars', 'Longest message (characters)', 100, 8000))),
      privacyGroup(),
      h('div', { class: 'ya-savebar' }, saveBtn, st));

    var preview = previewPanel();
    box.replaceChildren(h('div', { class: 'ya-settings-layout' }, form, preview.el));

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var cur = {};
      Object.keys(F).forEach(function (p) { F[p].setError(''); if (!isLocked(p)) cur[p] = F[p].get(); });
      var changed = changedSettings(orig, cur, locked);
      var errs = validateSettings(changed);
      var paths = Object.keys(changed);
      if (Object.keys(errs).length) return showErrors(errs, 'Check the highlighted fields.');
      if (!paths.length) return setStatus(st, 'Nothing to save: no changes.', 'muted');
      saveBtn.disabled = true;
      setStatus(st, 'Saving…');
      api('PUT', 'settings', unflatten(changed)).then(function (r) {
        if (!alive()) return;
        if (isPlain(r.settings)) orig = flatten(r.settings);
        else Object.keys(changed).forEach(function (p) { orig[p] = changed[p]; });
        if (orig['assistant.whatsapp'] != null && F['assistant.whatsapp']) { F['assistant.whatsapp'].input.value = String(orig['assistant.whatsapp']); updateWa(); }
        saveBtn.disabled = false;
        setStatus(st, 'Saved ' + paths.length + (paths.length === 1 ? ' change.' : ' changes.'), 'ok');
        preview.reload();
      }, function (err) {
        saveBtn.disabled = false;
        if (err.handled || !alive()) return;
        var map = {};
        Object.keys(err.fields).forEach(function (k) { map[closestPath(k, Object.keys(F)) || k] = String(err.fields[k]); });
        showErrors(map, err.message);
      });
    });

    function showErrors(map, msg) {
      var first = null;
      var orphan = [];
      Object.keys(map).forEach(function (p) {
        if (F[p]) { F[p].setError(map[p]); first = first || F[p].input; } else orphan.push(p + ': ' + map[p]);
      });
      setStatus(st, msg + (orphan.length ? ' ' + orphan.join(' ') : ''), 'bad');
      if (first) first.focus();
    }
  }

  /** Live widget preview: loads {public_api}widget.js inline into a fresh container. */
  function previewPanel() {
    var n = 0;
    var lang = 'en';
    var holder = h('div', { class: 'ya-preview-frame' });
    var note = h('p', { class: 'ya-hint', 'aria-live': 'polite' });
    var timer = 0;
    function onReady() { clearTimeout(timer); note.textContent = ''; }
    window.addEventListener('yuzu:ready', onReady);
    function reload() {
      if (!document.contains(holder) && n) return;
      n++;
      var base = S.publicApi ? new URL(S.publicApi.replace(/\/?$/, '/'), location.href).href : '';
      if (!base) { holder.replaceChildren(emptyEl('Preview unavailable: the public API address is unknown.')); return; }
      document.querySelectorAll('script[data-yuzu-preview]').forEach(function (s) { s.remove(); });
      try { delete window.Yuzu; } catch (e) { window.Yuzu = undefined; }
      var id = 'ya-preview-' + n;
      holder.replaceChildren(h('div', { id: id, class: 'ya-preview-mount' }));
      note.textContent = 'Loading preview…';
      var s = document.createElement('script');
      s.src = base + 'widget.js?preview=' + Date.now();
      s.async = true;
      s.setAttribute('data-api', base);
      s.setAttribute('data-inline', '#' + id);
      s.setAttribute('data-lang', lang);
      s.setAttribute('data-yuzu-preview', '');
      s.addEventListener('error', function () { note.textContent = 'The preview could not load the chat widget.'; });
      document.body.appendChild(s);
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (!holder.querySelector('[data-yuzu]')) note.textContent = 'The chat appears here once the assistant is ready: it needs an AI key, your business name and address, and must be switched on.';
      }, 6000);
    }
    var el = h('aside', { class: 'ya-card ya-preview', 'aria-label': 'Live preview' },
      h('div', { class: 'ya-card-head' }, h('h2', { text: 'Live preview' }),
        segmented('Preview language', [['en', 'English'], ['ar', 'Arabic']], lang, function (v) { lang = v; reload(); })),
      hint('This is the real assistant. Messages you send here are real chats and count towards your limits. It updates after you save.'),
      note, holder);
    setTimeout(reload, 0);
    return { el: el, reload: reload };
  }

  /* ==== Knowledge ==== */

  function screenKnowledge(main, arg, alive) {
    var tab = arg === 'pages' ? 'pages' : 'facts';
    main.appendChild(pageHead('Knowledge', 'What your assistant knows: short facts you write, and the pages of your website.'));
    var tabs = [['facts', 'Facts'], ['pages', 'Website pages']];
    var list = h('div', { class: 'ya-tabs', role: 'tablist', 'aria-label': 'Knowledge' });
    var panel = h('div', { class: 'ya-tabpanel', role: 'tabpanel', tabindex: '0' });
    var buttons = tabs.map(function (t) {
      var b = h('button', { type: 'button', role: 'tab', id: 'ya-tab-' + t[0], 'aria-selected': String(t[0] === tab), tabindex: t[0] === tab ? '0' : '-1', 'aria-controls': 'ya-tabpanel', text: t[1] });
      b.addEventListener('click', function () { location.hash = t[0] === 'pages' ? '#/knowledge/pages' : '#/knowledge'; });
      b.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        var other = buttons[(buttons.indexOf(b) + 1) % buttons.length];
        other.focus();
        other.click();
      });
      list.appendChild(b);
      return b;
    });
    panel.id = 'ya-tabpanel';
    panel.setAttribute('aria-labelledby', 'ya-tab-' + tab);
    main.appendChild(list);
    main.appendChild(panel);
    if (tab === 'facts') factsTab(panel, alive);
    else pagesTab(panel, alive);
    main.appendChild(testSearch());
    if (route.moved) setTimeout(function () { if (alive() && document.activeElement === main.querySelector('h1')) buttons[tab === 'pages' ? 1 : 0].focus(); }, 0);
  }

  function factsTab(panel, alive) {
    var q = '';
    var page = 1;
    var listBox = h('div');
    function refresh() {
      load(listBox, function () { return api('GET', 'facts' + qs({ page: page, q: q })); }, function (d) {
        var items = Array.isArray(d.items) ? d.items : [];
        if (!items.length) {
          listBox.appendChild(emptyEl(q ? 'No facts match "' + q + '".' : 'No facts yet. Add short answers you want the assistant to always get right, like opening hours or fees.'));
          return;
        }
        listBox.appendChild(h('ul', { class: 'ya-list' }, items.map(factItem)));
        add(listBox, [pager(d, function (p) { page = p; refresh(); })]);
      }, alive);
    }
    function factItem(f) {
      var dir = f.lang === 'ar' ? 'rtl' : 'auto';
      return h('li', { class: 'ya-item' },
        h('div', { class: 'ya-item-main' },
          h('p', { class: 'ya-item-title', dir: dir, text: String(f.topic || '') }),
          h('p', { class: 'ya-pre', dir: dir, text: String(f.fact || '') }),
          h('p', { class: 'ya-meta' }, badge(f.lang === 'ar' ? 'Arabic' : 'English'), f.always ? badge('Always included', 'info') : null, f.active === false ? badge('Off', 'warn') : null,
            f.url ? extLink(f.url, null, 'ya-url') : null, f.updated_at ? h('span', null, 'Updated ', timeEl(f.updated_at, true)) : null)),
        h('div', { class: 'ya-item-actions' },
          btn('Edit', { kind: 'small', aria: 'Edit fact: ' + String(f.topic || '') }, function () { factDialog(f, null, refresh); }),
          btn('Delete', { kind: 'small-danger', aria: 'Delete fact: ' + String(f.topic || '') }, function () {
            confirmBox('Delete this fact?', String(f.topic || ''), 'Delete').then(function (ok) {
              if (!ok) return;
              api('DELETE', 'facts/' + encodeURIComponent(f.id)).then(function () { flash('Fact deleted.'); refresh(); }, failFlash);
            });
          })));
    }
    panel.appendChild(h('div', { class: 'ya-toolbar' },
      searchBox('Search facts', q, function (v) { q = v; page = 1; refresh(); }),
      btn('Add a fact', { kind: 'primary' }, function () { factDialog(null, null, refresh); })));
    panel.appendChild(listBox);
    refresh();
  }

  /** Add/edit fact modal. `prefill` = { topic, lang } for new facts. */
  function factDialog(fact, prefill, onSaved) {
    var f0 = fact || Object.assign({ topic: '', fact: '', lang: 'en', url: '', always: false, active: true }, prefill || {});
    var topic = field({ label: 'Topic', value: String(f0.topic || ''), maxlength: 190, hint: 'A short title or the question, e.g. "Opening hours".', dir: 'auto' });
    var text = field({ label: 'Fact', type: 'textarea', rows: 5, value: String(f0.fact || ''), maxlength: 2000, hint: 'The correct answer, in plain words.', dir: 'auto' });
    var lang = field({ label: 'Language', type: 'select', options: [['en', 'English'], ['ar', 'Arabic']], value: f0.lang === 'ar' ? 'ar' : 'en' });
    var url = field({ label: 'Link for more details', optional: true, value: String(f0.url || ''), placeholder: 'https://example.com/page', inputmode: 'url' });
    var always = checkbox('Always give this to the assistant', !!f0.always, 'Use for key facts like hours, location or prices.');
    var active = checkbox('Active', f0.active !== false, 'Turn off to keep the fact without using it.');
    var st = status();
    var F = { topic: topic, fact: text, lang: lang, url: url, always: always, active: active };
    var dlg;
    var save = btn(fact ? 'Save fact' : 'Add fact', { submit: true, kind: 'primary' });
    var form = h('form', { class: 'ya-form', novalidate: true, id: uid('factform') }, topic.wrap, text.wrap, lang.wrap, url.wrap, always.wrap, active.wrap, st);
    function syncDir() { var rtl = lang.input.value === 'ar'; topic.input.dir = rtl ? 'rtl' : 'auto'; text.input.dir = rtl ? 'rtl' : 'auto'; }
    lang.input.addEventListener('change', syncDir);
    syncDir();
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = { topic: topic.input.value.trim(), fact: text.input.value.trim(), lang: lang.input.value, url: url.input.value.trim(), always: always.input.checked, active: active.input.checked };
      Object.keys(F).forEach(function (k) { F[k].setError(''); });
      var errs = validateFact(v);
      var keys = Object.keys(errs);
      if (keys.length) {
        keys.forEach(function (k) { F[k].setError(errs[k]); });
        setStatus(st, 'Check the highlighted fields.', 'bad');
        F[keys[0]].input.focus();
        return;
      }
      save.disabled = true;
      setStatus(st, 'Saving…');
      (fact ? api('PUT', 'facts/' + encodeURIComponent(fact.id), v) : api('POST', 'facts', v)).then(function () {
        dlg.close();
        flash(fact ? 'Fact saved.' : 'Fact added.');
        if (onSaved) onSaved();
      }, function (err) {
        save.disabled = false;
        if (err.handled) return;
        Object.keys(err.fields).forEach(function (k) { if (F[k]) F[k].setError(String(err.fields[k])); });
        setStatus(st, err.message, 'bad');
      });
    });
    save.setAttribute('form', form.id);
    dlg = openDialog({ title: fact ? 'Edit fact' : 'Add a fact', body: form, wide: true, actions: [btn('Cancel', {}, function () { dlg.close(); }), save] });
    topic.input.focus();
  }

  /* ---- crawl job (survives screen changes; the Pages tab shows it) ---- */

  var crawl = { running: false, stop: false, indexed: 0, last: null, message: '', tone: '' };
  var crawlUi = null;
  function crawlUpdate() { if (crawlUi) crawlUi(); }
  function stopCrawl() { crawl.stop = true; }

  function runCrawl(start, maxPages) {
    if (crawl.running) return;
    crawl.running = true;
    crawl.stop = false;
    crawl.indexed = 0;
    crawl.message = start ? 'Starting…' : 'Continuing…';
    crawl.tone = '';
    crawlUpdate();
    var first = start ? api('POST', 'knowledge/crawl', { max_pages: maxPages }) : Promise.resolve({});
    first.then(function (r) {
      if (r.crawl) crawl.last = r.crawl;
      return step();
    }).catch(function (e) {
      crawl.running = false;
      crawl.message = e.code === 'busy' ? 'A crawl is already running (maybe in another tab). You can continue it here.' : e.message;
      crawl.tone = 'bad';
      crawl.busy = e.code === 'busy';
      crawlUpdate();
    });
    function step() {
      if (crawl.stop || !S.authenticated) {
        crawl.running = false;
        crawl.message = 'Stopped. ' + crawl.indexed + ' pages added so far. You can continue later.';
        crawl.tone = 'warn';
        crawlUpdate();
        return null;
      }
      return api('POST', 'knowledge/crawl/step').then(function (r) {
        var s = r.step || {};
        if (r.crawl) crawl.last = r.crawl;
        crawl.indexed += +s.indexed || 0;
        crawl.busy = false;
        if (s.done) {
          crawl.running = false;
          crawl.message = 'Done. ' + crawl.indexed + ' pages added or updated' + (+s.errors ? ', ' + s.errors + ' with errors' : '') + '.';
          crawl.tone = 'ok';
          crawl.finished = true;
          crawlUpdate();
          return null;
        }
        crawl.message = 'Reading your website… ' + crawl.indexed + ' pages added, ' + formatNumber(s.queued) + ' waiting.';
        crawlUpdate();
        return step();
      });
    }
  }

  function pagesTab(panel, alive) {
    var q = '';
    var page = 1;
    var statsBox = h('div');
    var listBox = h('div');
    var maxPages = field({ label: 'Pages to read (most)', type: 'number', value: '200', min: 1, max: 2000, cls: 'ya-field-num' });
    var bar = h('span', { class: 'ya-progress-fill' });
    var progress = h('div', { class: 'ya-progress', role: 'progressbar', 'aria-label': 'Crawl progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, bar);
    var msg = h('p', { class: 'ya-status', role: 'status', 'aria-live': 'polite' });
    var startBtn = btn('Crawl website', { kind: 'primary' }, function () {
      var m = parseInt(maxPages.input.value, 10);
      runCrawl(true, m > 0 ? Math.min(m, 2000) : 200);
    });
    var contBtn = btn('Continue crawl', {}, function () { runCrawl(false); });
    var stopBtn = btn('Stop', { kind: 'danger' }, function () { stopCrawl(); crawl.message = 'Stopping after this step…'; crawlUpdate(); });

    crawlUi = function () {
      if (!alive()) return;
      var p = crawlProgress(crawl.last);
      var server = crawl.last && crawl.last.state;
      var showCont = !crawl.running && (crawl.busy || server === 'running');
      startBtn.hidden = crawl.running;
      maxPages.wrap.hidden = crawl.running;
      contBtn.hidden = !showCont;
      stopBtn.hidden = !crawl.running;
      progress.hidden = !crawl.running && !p.total;
      bar.style.width = p.pct + '%';
      progress.setAttribute('aria-valuenow', String(p.pct));
      progress.setAttribute('aria-valuetext', p.pct + '% (' + p.finished + ' of ' + p.total + ' pages)');
      var text = crawl.message || (server === 'running' ? 'A crawl was started and has not finished.' : '');
      setStatus(msg, text, crawl.tone);
      if (crawl.finished) { crawl.finished = false; refresh(); }
    };

    function refresh() {
      load(listBox, function () { return api('GET', 'knowledge' + qs({ page: page, q: q })); }, function (d) {
        if (!crawl.running && d.crawl) crawl.last = d.crawl;
        var s = d.stats || {};
        var langs = isPlain(s.languages) ? Object.keys(s.languages).map(function (l) { return (l || '?') + ' ' + formatNumber(s.languages[l]); }).join(', ') : '';
        statsBox.replaceChildren(h('div', { class: 'ya-stats' },
          stat('Pages', formatNumber(s.documents)), stat('Text sections', formatNumber(s.chunks)),
          stat('Languages', langs || '–'), stat('Last read', s.last_fetched ? timeAgo(s.last_fetched) : 'never')));
        crawlUi();
        var items = Array.isArray(d.items) ? d.items : [];
        if (!items.length) {
          listBox.appendChild(emptyEl(q ? 'No pages match "' + q + '".' : 'No pages yet. Click "Crawl website" so the assistant can learn from your site.'));
          return;
        }
        listBox.appendChild(h('ul', { class: 'ya-list' }, items.map(function (it) {
          return h('li', { class: 'ya-item' },
            h('div', { class: 'ya-item-main' },
              h('p', { class: 'ya-item-title', dir: 'auto', text: String(it.title || it.url || '(no title)') }),
              h('p', { class: 'ya-meta' }, extLink(it.url, null, 'ya-url'), it.lang ? badge(String(it.lang)) : null,
                h('span', { text: formatNumber(it.chunks) + ' sections' }),
                it.status && it.status !== 'ok' ? badge(String(it.status), 'warn') : null,
                it.fetched_at ? h('span', null, 'Read ', timeEl(it.fetched_at, true)) : null)),
            h('div', { class: 'ya-item-actions' }, btn('Remove', { kind: 'small-danger', aria: 'Remove page ' + String(it.url || '') }, function () {
              confirmBox('Remove this page?', 'The assistant will forget ' + String(it.url || '') + '. It comes back on the next crawl unless the page is gone.', 'Remove').then(function (ok) {
                if (!ok) return;
                api('DELETE', 'knowledge/documents' + qs({ url: it.url })).then(function () { flash('Page removed.'); refresh(); }, failFlash);
              });
            })));
        })));
        add(listBox, [pager(d, function (p) { page = p; refresh(); })]);
      }, alive);
    }

    panel.appendChild(statsBox);
    panel.appendChild(h('div', { class: 'ya-crawl' },
      h('h2', { text: 'Read your website' }),
      hint('Yuzu reads the pages of your website address and remembers the text. Run it again after you change your site. You can leave this page while it runs, but keep the panel open.'),
      h('div', { class: 'ya-row ya-row-end' }, maxPages.wrap, startBtn, contBtn, stopBtn), progress, msg));
    panel.appendChild(h('div', { class: 'ya-toolbar' }, searchBox('Search pages', q, function (v) { q = v; page = 1; refresh(); })));
    panel.appendChild(listBox);
    crawlUi();
    refresh();
  }

  function testSearch() {
    var f = field({ label: 'Ask a question', placeholder: 'e.g. Do you have 2-bedroom flats in Marina?', dir: 'auto' });
    var out = h('div', { 'aria-live': 'polite' });
    var go = btn('Search', { submit: true, kind: 'primary' });
    var form = h('form', { class: 'ya-row ya-row-end', role: 'search' }, f.wrap, go);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var query = f.input.value.trim();
      f.setError(query ? '' : 'Type a question first.');
      if (!query) return;
      go.disabled = true;
      out.replaceChildren(loadingEl('Searching…'));
      api('POST', 'knowledge/search', { query: query }).then(function (d) {
        var items = Array.isArray(d.items) ? d.items : [];
        out.replaceChildren(items.length ? h('ol', { class: 'ya-list ya-results' }, items.map(function (it) {
          return h('li', { class: 'ya-item' }, h('div', { class: 'ya-item-main' },
            h('p', { class: 'ya-item-title', dir: 'auto' }, String(it.title || it.url || ''), it.heading ? h('span', { class: 'ya-muted', text: ' › ' + String(it.heading) }) : null),
            h('p', { class: 'ya-pre', dir: 'auto', text: String(it.text || '') }),
            h('p', { class: 'ya-meta' }, it.url ? extLink(it.url, null, 'ya-url') : null, it.score != null ? h('span', { text: 'Match: ' + (Math.round(+it.score * 100) / 100) }) : null)));
        })) : emptyEl('Nothing found. Add a fact or crawl your website so the assistant can answer this.'));
      }, function (e) { if (!e.handled) out.replaceChildren(errorEl(e)); }).then(function () { go.disabled = false; });
    });
    return card('Test search', [hint('See what the assistant would find for a question.'), form, out]);
  }

  /* ==== Conversations ==== */

  var convState = { filter: 'all', q: '', page: 1 };

  function screenConversations(main, arg, alive) {
    if (arg) return conversationDetail(main, arg, alive);
    main.appendChild(pageHead('Conversations', 'Chats between visitors and your assistant.'));
    var listBox = h('div');
    function refresh() {
      load(listBox, function () { return api('GET', 'conversations' + qs({ page: convState.page, q: convState.q, filter: convState.filter })); }, function (d) {
        var items = Array.isArray(d.items) ? d.items : [];
        if (!items.length) {
          listBox.appendChild(emptyEl(convState.q || convState.filter !== 'all' ? 'No conversations match.' : 'No conversations yet. They show up here once visitors chat with your assistant.'));
          return;
        }
        listBox.appendChild(h('p', { class: 'ya-muted', text: formatNumber(d.total) + ' conversations' }));
        listBox.appendChild(h('ul', { class: 'ya-list' }, items.map(function (c) {
          return h('li', { class: 'ya-item ya-item-link' },
            h('div', { class: 'ya-item-main' },
              h('a', { href: '#/conversations/' + encodeURIComponent(String(c.id)), class: 'ya-item-title', dir: 'auto', text: String(c.first_question || '(no question)') }),
              h('p', { class: 'ya-meta' }, timeEl(c.last_message_at || c.started_at, true),
                h('span', { text: formatNumber(c.message_count) + ' messages' }), c.lang ? badge(String(c.lang)) : null,
                c.ref ? badge(String(c.ref)) : null, +c.unanswered ? badge('Unanswered', 'warn') : null, +c.down ? badge('Not helpful', 'bad') : null,
                c.start_page ? h('span', { class: 'ya-url', dir: 'auto', text: String(c.start_page) }) : null)));
        })));
        add(listBox, [pager(d, function (p) { convState.page = p; refresh(); })]);
      }, alive);
    }
    main.appendChild(h('div', { class: 'ya-toolbar' },
      segmented('Show', [['all', 'All'], ['unanswered', 'Unanswered'], ['down', 'Not helpful']], convState.filter, function (v) { convState.filter = v; convState.page = 1; refresh(); }),
      searchBox('Search words, or a reference like YZ-4K7Q', convState.q, function (v) { convState.q = v; convState.page = 1; refresh(); })));
    main.appendChild(listBox);
    refresh();
  }

  function conversationDetail(main, id, alive) {
    main.appendChild(h('p', null, h('a', { href: '#/conversations', class: 'ya-back', text: '← All conversations' })));
    var head = pageHead('Conversation');
    main.appendChild(head);
    var box = h('div');
    main.appendChild(box);
    load(box, function () { return api('GET', 'conversations/' + encodeURIComponent(id)); }, function (d) {
      var c = d.conversation || {};
      var msgs = Array.isArray(d.messages) ? d.messages : [];
      var del = btn('Delete conversation', { kind: 'danger' }, function () {
        confirmBox('Delete this conversation?', 'It will be removed for good.', 'Delete').then(function (ok) {
          if (!ok) return;
          api('DELETE', 'conversations/' + encodeURIComponent(id)).then(function () { flash('Conversation deleted.'); location.hash = '#/conversations'; }, failFlash);
        });
      });
      box.appendChild(h('div', { class: 'ya-card' },
        h('dl', { class: 'ya-dl' },
          di('Started', timeEl(c.started_at)), di('Language', String(c.lang || '')),
          di('Started on', c.start_page ? extLink(c.start_page, null, 'ya-url') : ''),
          di('Messages', formatNumber(c.message_count || msgs.length)),
          c.ref ? di('Reference', String(c.ref), 'ya-url') : null,
          'consent_at' in c ? di('Consent', c.consent_at ? timeEl(c.consent_at) : 'Not given') : null,
          Array.isArray(c.leads) && c.leads.length ? di('Leads', c.leads.map(function (l) {
            return h('a', { href: '#/leads/' + encodeURIComponent(String(l)), text: 'Lead #' + String(l) });
          }), 'ya-row') : null),
        h('div', { class: 'ya-row' }, del)));
      if (!msgs.length) { box.appendChild(emptyEl('This conversation has no messages.')); return; }
      box.appendChild(h('ol', { class: 'ya-chat', 'aria-label': 'Messages' }, msgs.map(messageEl)));
    }, alive);
  }

  function messageEl(m) {
    var bot = m.role !== 'user';
    var links = Array.isArray(m.links) ? m.links : [];
    return h('li', { class: 'ya-msg ' + (bot ? 'ya-msg-bot' : 'ya-msg-user') },
      h('p', { class: 'ya-msg-who', text: bot ? 'Assistant' : 'Visitor' }),
      bot ? h('div', { class: 'ya-bubble ya-md', dir: 'auto' }, renderMarkdown(m.content)) : h('div', { class: 'ya-bubble', dir: 'auto', text: String(m.content == null ? '' : m.content) }),
      links.length ? h('ul', { class: 'ya-msg-links' }, links.map(function (l) {
        var url = typeof l === 'string' ? l : l && (l.url || l.href);
        var label = typeof l === 'string' ? l : l && (l.title || l.label || l.url);
        return h('li', null, extLink(String(url || ''), label));
      })) : null,
      h('p', { class: 'ya-meta' }, timeEl(m.created_at),
        bot && (m.provider || m.model) ? h('span', { text: [m.provider, m.model].filter(Boolean).map(String).join(' · ') }) : null,
        m.no_info ? badge('No answer found', 'warn') : null,
        m.feedback === 1 ? badge('Helpful', 'ok') : m.feedback === -1 ? badge('Not helpful', 'bad') : null,
        !bot && m.page ? h('span', { class: 'ya-url', dir: 'auto', text: 'On ' + String(m.page) }) : null));
  }

  /* ==== Leads ==== */

  var leadState = { status: 'all', q: '', page: 1 };

  function screenLeads(main, arg, alive) {
    if (arg) return leadDetail(main, arg, alive);
    var csv = h('a', { class: 'ya-btn', href: exportHref(API, leadState.status), download: '' }, 'Export CSV');
    main.appendChild(pageHead('Leads', 'Visitors who asked your team to contact them.', csv));
    var listBox = h('div');
    function refresh() {
      csv.setAttribute('href', exportHref(API, leadState.status));
      load(listBox, function () {
        return Promise.all([api('GET', 'leads' + qs({ page: leadState.page, q: leadState.q, status: leadState.status })), packs()]);
      }, function (r) {
        var d = r[0], defs = packFields(r[1]);
        var items = Array.isArray(d.items) ? d.items : [];
        if (leadState.status === 'new' && !leadState.q) setLeadCount(+d.total || 0);
        if (!items.length) {
          listBox.appendChild(leadState.q || leadState.status !== 'all' ? emptyEl('No leads match.')
            : emptyEl('No leads yet. When visitors ask for a callback or a viewing, their details show up here.', h('a', { href: '#/settings/leads', class: 'ya-btn', text: 'Lead form settings' })));
          return;
        }
        listBox.appendChild(h('p', { class: 'ya-muted', text: formatNumber(d.total) + (+d.total === 1 ? ' lead' : ' leads') }));
        listBox.appendChild(h('ul', { class: 'ya-list' }, items.map(function (l) {
          var sum = fieldsSummary(l.fields, defs).map(function (x) { return x[0] + ': ' + x[1]; }).join(' · ');
          return h('li', { class: 'ya-item' },
            h('div', { class: 'ya-item-main' },
              h('p', { class: 'ya-lead-head' }, h('a', { href: '#/leads/' + encodeURIComponent(String(l.id)), class: 'ya-item-title', dir: 'auto', text: String(l.name || '(no name)') }), statusPill(l.status)),
              h('p', { class: 'ya-meta' }, phoneLinks(l.phone), l.email ? mailLink(l.email) : null,
                l.ref ? badge(String(l.ref)) : null, timeEl(l.created_at, true)),
              sum ? h('p', { class: 'ya-muted', dir: 'auto', text: sum }) : null));
        })));
        add(listBox, [pager(d, function (p) { leadState.page = p; refresh(); })]);
      }, alive);
    }
    main.appendChild(h('div', { class: 'ya-toolbar' },
      segmented('Status', [['all', 'All']].concat(LEAD_STATUS), leadState.status, function (v) { leadState.status = v; leadState.page = 1; refresh(); }),
      searchBox('Search name, phone, email or reference like YZ-4K7Q', leadState.q, function (v) { leadState.q = v; leadState.page = 1; refresh(); })));
    main.appendChild(listBox);
    refresh();
  }

  function leadDetail(main, id, alive) {
    main.appendChild(h('p', null, h('a', { href: '#/leads', class: 'ya-back', text: '← All leads' })));
    var head = pageHead('Lead');
    main.appendChild(head);
    var box = h('div', { class: 'ya-stack' });
    main.appendChild(box);
    var path = 'leads/' + encodeURIComponent(id);
    load(box, function () { return Promise.all([api('GET', path), packs()]); }, function (r) {
      var l = r[0].lead || {}, conv = r[0].conversation;
      var h1 = head.querySelector('h1');
      h1.textContent = String(l.name || 'Lead');
      h1.setAttribute('dir', 'auto');
      var pill = h('span', null, statusPill(l.status));
      var stSt = status();
      var seg = segmented('Status', LEAD_STATUS, l.status, function (v) {
        setStatus(stSt, 'Saving…');
        api('PUT', path, { status: v }).then(function (x) {
          l = x.lead || Object.assign(l, { status: v });
          pill.replaceChildren(statusPill(l.status));
          setStatus(stSt, 'Saved.', 'ok');
          leadCount();
        }, function (e) { if (!e.handled) setStatus(stSt, e.message, 'bad'); });
      });
      var dl = h('dl', { class: 'ya-dl' },
        di('Status', pill), di('Received', timeEl(l.created_at)), di('Mobile', phoneLinks(l.phone)),
        di('Email', l.email ? mailLink(l.email) : ''),
        l.message ? di('Message', String(l.message), 'ya-pre') : null,
        fieldsSummary(l.fields, packFields(r[1])).map(function (x) { return di(x[0], x[1]); }),
        di('Page', l.page ? extLink(l.page, null, 'ya-url') : ''),
        di('Language', l.lang === 'ar' ? 'Arabic' : l.lang === 'en' ? 'English' : String(l.lang || '')),
        l.ref ? di('Reference', String(l.ref), 'ya-url') : null,
        di('Consent', l.consent_at ? timeEl(l.consent_at) : 'Not recorded'),
        di('Team notified', l.notified ? 'Yes' : 'No'));
      var cid = conv && conv.id != null ? conv.id : l.conversation_id;
      box.appendChild(card(null, [dl, h('div', { class: 'ya-row' }, cid != null ? h('a', { class: 'ya-btn', href: '#/conversations/' + encodeURIComponent(String(cid)), text: 'Read the chat' }) : h('span', { class: 'ya-muted', text: 'The chat was deleted.' }))]));
      box.appendChild(card('Status', [h('div', { class: 'ya-row' }, seg, stSt)]));

      var note = field({ label: 'Notes for your team', type: 'textarea', rows: 4, maxlength: 1000, value: String(l.note || ''), dir: 'auto', hint: 'Only you see this. Up to 1000 characters.' });
      var noteSt = status();
      var saveNote = btn('Save note', { kind: 'primary' }, function () {
        var v = note.input.value.trim();
        var e = textLen(v, 0, 1000);
        note.setError(e);
        if (e) return note.input.focus();
        saveNote.disabled = true;
        setStatus(noteSt, 'Saving…');
        api('PUT', path, { note: v }).then(function () { setStatus(noteSt, 'Note saved.', 'ok'); }, function (x) {
          if (x.handled) return;
          if (x.fields.note) note.setError(String(x.fields.note));
          setStatus(noteSt, x.message, 'bad');
        }).then(function () { saveNote.disabled = false; });
      });
      box.appendChild(card('Notes', [note.wrap, h('div', { class: 'ya-row' }, saveNote, noteSt)]));
      box.appendChild(h('div', { class: 'ya-row' }, btn('Delete lead', { kind: 'danger' }, function () {
        confirmBox('Delete this lead?', 'The details of ' + String(l.name || 'this visitor') + ' will be removed for good. The chat stays.', 'Delete').then(function (ok) {
          if (!ok) return;
          api('DELETE', path).then(function () { flash('Lead deleted.'); leadCount(); location.hash = '#/leads'; }, failFlash);
        });
      })));
    }, alive);
  }

  /* ==== Privacy ==== */

  function screenPrivacy(main, arg, alive) {
    main.appendChild(pageHead('Privacy', "Find, download or erase what Yuzu stores about one person, and get text for your privacy policy."));
    var phone = field({ label: 'Mobile number', optional: true, inputmode: 'tel', placeholder: '+971 50 123 4567', dir: 'ltr' });
    var email = field({ label: 'Email', optional: true, type: 'email', inputmode: 'email', placeholder: 'name@example.com', spellcheck: 'false' });
    var ref = field({ label: 'Reference', optional: true, placeholder: 'YZ-4K7Q', spellcheck: 'false' });
    var st = status();
    var go = btn('Find', { submit: true, kind: 'primary' });
    var out = h('div', { class: 'ya-stack', 'aria-live': 'polite' });
    var form = h('form', { class: 'ya-form', novalidate: true }, h('div', { class: 'ya-cols ya-cols-3' }, phone.wrap, email.wrap, ref.wrap), h('div', { class: 'ya-row' }, go, st));
    var query = null;
    function body() {
      var b = {};
      if (phone.input.value.trim()) b.phone = phone.input.value.trim();
      if (email.input.value.trim()) b.email = email.input.value.trim();
      if (ref.input.value.trim()) b.ref = ref.input.value.trim().toUpperCase();
      return b;
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      [phone, email, ref].forEach(function (f) { f.setError(''); });
      var b = body();
      if (!Object.keys(b).length) { setStatus(st, 'Enter a mobile number, an email or a reference.', 'bad'); phone.input.focus(); return; }
      if (b.email && !isEmail(b.email)) { email.setError('Enter an email address, like name@example.com.'); email.input.focus(); return; }
      if (b.ref && !/^YZ-[A-Z0-9]{4,8}$/.test(b.ref)) { ref.setError('References look like YZ-4K7Q.'); ref.input.focus(); return; }
      go.disabled = true;
      setStatus(st, 'Searching…');
      api('POST', 'privacy/find', b).then(function (d) {
        query = b;
        setStatus(st, '');
        showFound(d);
      }, function (x) {
        if (x.handled) return;
        [['phone', phone], ['email', email], ['ref', ref]].forEach(function (p) { if (x.fields[p[0]]) p[1].setError(String(x.fields[p[0]])); });
        setStatus(st, x.message, 'bad');
      }).then(function () { go.disabled = false; });
    });

    function showFound(d) {
      var leads = Array.isArray(d.leads) ? d.leads : [];
      var convs = Array.isArray(d.conversations) ? d.conversations : [];
      var mentions = Array.isArray(d.mentions) ? d.mentions : [];
      out.replaceChildren();
      if (!leads.length && !convs.length && !mentions.length) { out.appendChild(emptyEl('Nothing found. Yuzu stores no lead or chat for these details.')); return; }
      out.appendChild(h('p', { text: 'Found ' + leads.length + (leads.length === 1 ? ' lead' : ' leads') + ' and ' + convs.length + (convs.length === 1 ? ' conversation.' : ' conversations.') }));
      if (leads.length) out.appendChild(h('ul', { class: 'ya-list', 'aria-label': 'Leads found' }, leads.map(function (l) {
        return h('li', { class: 'ya-item' }, h('div', { class: 'ya-item-main' },
          h('a', { href: '#/leads/' + encodeURIComponent(String(l.id)), class: 'ya-item-title', dir: 'auto', text: String(l.name || '(no name)') }),
          h('p', { class: 'ya-meta' }, statusPill(l.status), h('span', { dir: 'ltr', text: phoneText(l.phone) }), l.email ? h('span', { text: String(l.email) }) : null, timeEl(l.created_at, true))));
      })));
      function convList(list, label) {
        return h('ul', { class: 'ya-list', 'aria-label': label }, list.map(function (c) {
          return h('li', { class: 'ya-item' }, h('div', { class: 'ya-item-main' },
            h('a', { href: '#/conversations/' + encodeURIComponent(String(c.id)), class: 'ya-item-title', dir: 'auto', text: String(c.first_question || 'Conversation #' + c.id) }),
            h('p', { class: 'ya-meta' }, c.ref ? badge(String(c.ref)) : null, timeEl(c.started_at || c.last_message_at, true), c.message_count != null ? h('span', { text: formatNumber(c.message_count) + ' messages' }) : null)));
        }));
      }
      if (convs.length) out.appendChild(convList(convs, 'Conversations found'));
      if (mentions.length) {
        out.appendChild(h('p', { text: mentions.length === 1
          ? "1 other chat mentions these details but isn't linked to this person. It may be someone else's, so it is not downloaded or erased below. Open it and delete it yourself if it is theirs."
          : mentions.length + " other chats mention these details but aren't linked to this person. They may be someone else's, so they are not downloaded or erased below. Open them and delete any that are theirs." }));
        out.appendChild(convList(mentions, 'Other chats that mention these details'));
      }
      var dst = status();
      var dl = btn('Download their data', {}, function () {
        dl.disabled = true;
        api('POST', 'privacy/export', query, true).then(function (t) {
          download(t, 'yuzu-data-' + new Date().toISOString().slice(0, 10) + '.json');
          setStatus(dst, 'Downloaded.', 'ok');
        }, function (x) { if (!x.handled) setStatus(dst, x.message, 'bad'); }).then(function () { dl.disabled = false; });
      });
      var er = btn('Erase their data', { kind: 'danger' }, function () { eraseDialog(); });
      out.appendChild(h('div', { class: 'ya-row' }, dl, er, dst));
    }

    function eraseDialog() {
      var f = field({ label: 'Type ERASE to confirm', autocomplete: 'off', spellcheck: 'false' });
      var dst = status();
      var dlg;
      var yes = btn('Erase for good', { kind: 'danger', disabled: true }, function () {
        yes.disabled = true;
        setStatus(dst, 'Erasing…');
        api('POST', 'privacy/erase', Object.assign({ confirm: true }, query)).then(function (r) {
          dlg.close();
          out.replaceChildren(h('p', { class: 'ya-banner ya-ok', text: 'Erased ' + formatNumber(r.leads) + ' leads and ' + formatNumber(r.conversations) + ' conversations.' }));
          query = null;
          leadCount();
        }, function (x) { yes.disabled = false; if (!x.handled) setStatus(dst, x.message, 'bad'); });
      });
      f.input.addEventListener('input', function () { yes.disabled = f.input.value.trim() !== 'ERASE'; });
      f.input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); if (!yes.disabled) yes.click(); } });
      dlg = openDialog({ title: 'Erase this person\'s data?', body: [h('p', { text: 'Their leads, chats and messages found above are deleted for good. This can\'t be undone. Download their data first if they asked for a copy.' }), f.wrap, dst],
        actions: [btn('Cancel', {}, function () { dlg.close(); }), yes] });
      f.input.focus();
    }

    main.appendChild(card('Find a person\'s data', [hint('Search by any one of these. Phone and email must match exactly; the reference is in the WhatsApp message the visitor sent you.'), form, out]));
    var pol = h('div', { class: 'ya-stack' });
    main.appendChild(card('Text for your privacy policy', [hint('A ready paragraph listing what Yuzu stores, the AI providers it uses, how long it keeps data and how visitors can ask for deletion. Check it, then add it to your privacy policy page.'), pol]));
    load(pol, function () {
      return Promise.all([api('GET', 'privacy/policy-text'), api('GET', 'ai').catch(function (e) { if (e.handled) throw e; return null; })]);
    }, function (r) {
      var d = r[0];
      var ai = r[1];
      if (ai && Array.isArray(ai.providers_used)) {
        pol.appendChild(h('p', { class: 'ya-banner' }, h('strong', { text: 'Providers that receive visitor messages in the current AI mode (' + modeName(ai.mode) + '): ' }),
          ai.providers_used.length ? ai.providers_used.map(String).join(', ') : 'none yet (no AI key is set).'));
      }
      var en = codeArea(d.en, 'Privacy policy text (English)', 7);
      var ar = codeArea(d.ar, 'Privacy policy text (Arabic)', 7, 'rtl');
      ar.setAttribute('lang', 'ar');
      en.classList.add('ya-prose');
      ar.classList.add('ya-prose');
      pol.appendChild(h('div', { class: 'ya-cols' },
        h('div', { class: 'ya-stack-s' }, h('p', { class: 'ya-label', text: 'English' }), en, copyRow(en, 'Copy English text')),
        h('div', { class: 'ya-stack-s' }, h('p', { class: 'ya-label', text: 'Arabic' }), ar, copyRow(ar, 'Copy Arabic text'))));
    }, alive);
  }

  /* ==== Unanswered ==== */

  function screenUnanswered(main, arg, alive) {
    var days = 30;
    main.appendChild(pageHead('Unanswered questions', 'Questions your assistant couldn\'t answer, or answers visitors marked as not helpful. Add a fact so it knows next time.'));
    var listBox = h('div');
    function refresh() {
      load(listBox, function () { return api('GET', 'unanswered' + qs({ days: days })); }, function (d) {
        var items = Array.isArray(d.items) ? d.items : [];
        if (!items.length) { listBox.appendChild(emptyEl('Nothing here. Your assistant answered everything in this period.')); return; }
        listBox.appendChild(h('ul', { class: 'ya-list' }, items.map(function (it) {
          var q = String(it.question || '');
          return h('li', { class: 'ya-item' },
            h('div', { class: 'ya-item-main' },
              h('p', { class: 'ya-item-title', dir: 'auto', text: q || '(empty question)' }),
              it.answer ? h('p', { class: 'ya-pre ya-muted', dir: 'auto', text: String(it.answer) }) : null,
              h('p', { class: 'ya-meta' }, badge(it.reason === 'down' ? 'Not helpful' : 'No answer found', it.reason === 'down' ? 'bad' : 'warn'),
                timeEl(it.created_at, true), it.page ? h('span', { class: 'ya-url', dir: 'auto', text: String(it.page) }) : null,
                it.conversation_id != null ? h('a', { href: '#/conversations/' + encodeURIComponent(String(it.conversation_id)), text: 'View chat' }) : null)),
            h('div', { class: 'ya-item-actions' }, btn('Add a fact', { kind: 'small', aria: 'Add a fact for: ' + q }, function () {
              factDialog(null, { topic: q.slice(0, 190), lang: hasArabic(q) ? 'ar' : 'en' }, null);
            })));
        })));
      }, alive);
    }
    main.appendChild(h('div', { class: 'ya-toolbar' }, segmented('Period', [['7', '7 days'], ['30', '30 days'], ['90', '90 days']], '30', function (v) { days = +v; refresh(); })));
    main.appendChild(listBox);
    refresh();
  }

  /* ==== Usage ==== */

  function screenUsage(main, arg, alive) {
    var days = 30;
    main.appendChild(pageHead('Usage', 'How often your assistant called the AI models, and what paid models cost (Yuzu\'s estimate).'));
    var box = h('div', { class: 'ya-stack' });
    function refresh() {
      load(box, function () { return api('GET', 'usage' + qs({ days: days })); }, function (d) {
        var t = d.totals || {};
        var cost = +(t.cost_usd != null ? t.cost_usd : d.cost) || 0;
        box.appendChild(h('div', { class: 'ya-stats ya-card' },
          stat('AI calls', formatNumber(t.calls)), stat('Worked', formatNumber(t.ok)), stat('Failed', formatNumber(t.failed)),
          stat('Tokens', formatNumber(t.tokens)), stat('Conversations', formatNumber(t.conversations)),
          h('div', { class: 'ya-stat' }, h('span', { class: 'ya-stat-v', text: formatUsd(cost).replace('US$', '$') }), h('span', { class: 'ya-aed', text: '≈ ' + formatAed(cost) }), h('span', { class: 'ya-stat-l', text: 'Cost (US$)' }))));
        if (!cost && (d.mode || 'free_only') === 'free_only') box.appendChild(h('p', { class: 'ya-banner ya-ok', text: 'Cost: AED 0 — free models only.' }));
        var m = isPlain(d.month) ? d.month : null;
        if (m && +m.budget_usd > 0) box.appendChild(h('p', { class: 'ya-muted' }, 'This month (' + String(m.month) + ', UTC): ' + formatUsd(m.spent_usd) + ' of ' + formatUsd(m.budget_usd) + ' budget. ', h('a', { href: '#/ai', text: 'AI mode' })));
        var series = fillDays(d.days, days, new Date().toISOString().slice(0, 10));
        box.appendChild(card('AI calls per day', chart(series)));
        var ps = Array.isArray(d.providers) ? d.providers : [];
        var anyEstimated = ps.some(function (p) { return +p.estimated > 0; });
        box.appendChild(card('By model', ps.length ? [h('div', { class: 'ya-table-wrap' }, h('table', { class: 'ya-table' },
          h('thead', null, h('tr', null, ['Provider', 'Model', 'Calls', 'Worked', 'Failed', 'Tokens', 'Avg. time', 'Backup used', 'Cost (US$)'].map(function (x, i) { return h('th', { scope: 'col', class: i > 1 ? 'ya-num' : null, text: x }); }))),
          h('tbody', null, ps.map(function (p) {
            return h('tr', null, h('td', null, String(p.provider || ''), p.billing === 'paid' ? ' ' : null, p.billing === 'paid' ? badge('Paid', 'warn') : null), h('td', { text: String(p.model || '') }),
              h('td', { class: 'ya-num', text: formatNumber(p.calls) }), h('td', { class: 'ya-num', text: formatNumber(p.ok) }),
              h('td', { class: 'ya-num', text: formatNumber(p.failed) }), h('td', { class: 'ya-num', text: formatNumber(p.tokens) }),
              h('td', { class: 'ya-num', text: p.avg_latency_ms ? (p.avg_latency_ms / 1000).toFixed(1) + ' s' : '–' }),
              h('td', { class: 'ya-num', text: formatPercent(p.fallback_rate) }),
              h('td', { class: 'ya-num' }, formatUsd(p.cost_usd).replace('US$', '$'), +p.estimated > 0 ? h('span', { class: 'ya-est', title: 'Token counts missing; estimated from text length', text: ' *' }) : null,
                +p.estimated > 0 ? h('span', { class: 'ya-sr', text: ' (estimated for ' + formatNumber(p.estimated) + ' calls: token counts missing)' }) : null));
          })))), anyEstimated ? hint('* Some token counts were missing; Yuzu estimated them from the text length (this errs high).') : null] : emptyEl('No AI calls in this period.')));

        var cc = isPlain(d.conversations_cost) ? d.conversations_cost : null;
        if (cc) {
          var top = Array.isArray(cc.top) ? cc.top.filter(function (x) { return +x.cost_usd > 0; }) : [];
          box.appendChild(card('Cost per conversation', [h('div', { class: 'ya-stats' },
            h('div', { class: 'ya-stat' }, h('span', { class: 'ya-stat-v', text: formatUsd(cc.avg_cost_usd).replace('US$', '$') }), h('span', { class: 'ya-aed', text: '≈ ' + formatAed(cc.avg_cost_usd) }), h('span', { class: 'ya-stat-l', text: 'Average per conversation' })),
            stat('Conversations with AI answers', formatNumber(cc.conversations)),
            h('div', { class: 'ya-stat' }, h('span', { class: 'ya-stat-v', text: formatUsd(cc.chat_cost_usd).replace('US$', '$') }), h('span', { class: 'ya-aed', text: '≈ ' + formatAed(cc.chat_cost_usd) }), h('span', { class: 'ya-stat-l', text: 'Cost of all conversations' }))),
          top.length ? h('ol', { class: 'ya-list', 'aria-label': 'Most expensive conversations' }, top.map(function (x) {
            return h('li', { class: 'ya-item' }, h('div', { class: 'ya-item-main' },
              h('a', { href: '#/conversations/' + encodeURIComponent(String(x.id)), class: 'ya-item-title', dir: 'auto', text: String(x.first_question || 'Conversation #' + x.id) }),
              h('p', { class: 'ya-meta' }, x.started_at ? timeEl(x.started_at, true) : null, h('span', { text: formatNumber(x.calls) + ' AI calls' }))),
              h('div', { class: 'ya-item-actions' }, moneyEl(x.cost_usd)));
          })) : hint('No paid AI calls in this period.')]));
        }
      }, alive);
    }
    main.appendChild(h('div', { class: 'ya-toolbar' }, segmented('Period', [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']], '30', function (v) { days = +v; refresh(); })));
    main.appendChild(box);
    refresh();
  }

  function chart(series) {
    // TOP: room above the plot for the top axis label (its glyphs sit above y = 0). PAD fits the
    // widest axis label left of the plot. Sized for the phone font (18 units monospace, about 11
    // a character; admin.css), so the labels fit at every width.
    var W = 720, H = 180, TOP = 16;
    var L0 = barLayout(series, W, H);
    var PAD = Math.max(28, formatNumber(L0.max).length * 11 + 10);
    var L = barLayout(series, W - PAD, H);
    var total = 0, failed = 0;
    series.forEach(function (d) { total += d.ok + d.failed; failed += d.failed; });
    var g = [];
    [0, 0.5, 1].forEach(function (f) {
      var y = H - f * H + 0.5;
      g.push(svg('line', { x1: PAD, x2: W, y1: y, y2: y, class: 'ya-grid-line' }));
      g.push(svg('text', { x: PAD - 6, y: y + 4, 'text-anchor': 'end', class: 'ya-axis' }));
      g[g.length - 1].textContent = formatNumber(L.max * f);
    });
    L.bars.forEach(function (b, bi) {
      var t = svg('title');
      t.textContent = b.date + ': ' + b.ok + ' worked, ' + b.failed + ' failed' + (series[bi] && series[bi].cost ? ', cost ' + formatUsd(series[bi].cost) : '');
      var grp = svg('g', { transform: 'translate(' + PAD + ',0)' }, [t]);
      grp.appendChild(svg('rect', { x: b.x, y: Math.max(0, H - Math.max(b.okH + b.failH, 0)), width: b.w, height: H, class: 'ya-hit' }));
      if (b.okH > 0) grp.appendChild(svg('rect', { x: b.x, y: b.okY, width: b.w, height: b.okH, rx: 2, class: 'ya-bar-ok' }));
      if (b.failH > 0) grp.appendChild(svg('rect', { x: b.x, y: b.failY, width: b.w, height: b.failH, rx: 2, class: 'ya-bar-fail' }));
      g.push(grp);
    });
    var first = svg('text', { x: PAD, y: H + 20, class: 'ya-axis' });
    first.textContent = series.length ? series[0].date : '';
    var last = svg('text', { x: W, y: H + 20, 'text-anchor': 'end', class: 'ya-axis' });
    last.textContent = series.length ? series[series.length - 1].date : '';
    g.push(first, last);
    var s = svg('svg', { viewBox: '0 ' + (-TOP) + ' ' + W + ' ' + (H + 28 + TOP), class: 'ya-chart', role: 'img', 'aria-label': formatNumber(total) + ' AI calls over ' + series.length + ' days, ' + formatNumber(failed) + ' failed.' }, g);
    return [s, h('p', { class: 'ya-legend' }, h('span', { class: 'ya-key ya-key-ok' }), 'Worked ', h('span', { class: 'ya-key ya-key-fail' }), 'Failed (another model answered or the visitor saw an error)')];
  }

  /* ==== Change password ==== */

  function screenPassword(main) {
    main.appendChild(pageHead('Change password', 'Other devices logged in to this panel will be logged out.'));
    var cur = passwordField({ label: 'Current password', autocomplete: 'current-password' });
    var pw = passwordField({ label: 'New password', autocomplete: 'new-password', hint: 'At least 10 characters.' });
    var pw2 = passwordField({ label: 'Type the new password again', autocomplete: 'new-password' });
    var st = status();
    var submit = btn('Change password', { submit: true, kind: 'primary' });
    var form = h('form', { class: 'ya-card ya-form ya-narrow', novalidate: true }, cur.wrap, pw.wrap, pw2.wrap, h('div', { class: 'ya-row' }, submit, st));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      [cur, pw, pw2].forEach(function (f) { f.setError(''); });
      if (!cur.input.value) { cur.setError('Enter your current password.'); cur.input.focus(); return; }
      var pe = passwordError(pw.input.value);
      if (pe) { pw.setError(pe); pw.input.focus(); return; }
      if (pw.input.value !== pw2.input.value) { pw2.setError("The two passwords don't match."); pw2.input.focus(); return; }
      submit.disabled = true;
      setStatus(st, 'Saving…');
      api('POST', 'password', { current: cur.input.value, password: pw.input.value }).then(function () {
        form.reset();
        setStatus(st, 'Password changed.', 'ok');
        return api('GET', 'session').then(applySession);
      }, function (err) {
        if (err.handled) return;
        if (err.code === 'wrong_password') { cur.setError(err.message); cur.input.focus(); }
        if (err.fields.password) pw.setError(String(err.fields.password));
        setStatus(st, err.message, 'bad');
      }).then(function () { submit.disabled = false; });
    });
    main.appendChild(form);
  }

  /* ==== Toasts and boot ==== */

  var toast = h('div', { class: 'ya-toast', role: 'status', 'aria-live': 'polite' });
  document.body.appendChild(toast);
  var toastTimer = 0;
  function flash(text, tone) {
    toast.textContent = text;
    toast.className = 'ya-toast ya-toast-on' + (tone ? ' ya-' + tone : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.className = 'ya-toast'; }, 4000);
  }

  function boot() {
    ROOT.replaceChildren(h('div', { class: 'ya-auth' }, loadingEl('Loading Yuzu…')));
    api('GET', 'session').then(function (d) {
      applySession(d);
      if (S.authenticated) return showApp();
      if (S.auth === 'host') return authFrame('Please log in', h('p', { class: 'ya-lead', text: 'Log in to your website as an administrator, then open this page again.' }), null);
      if (S.setupNeeded) return showSetup();
      showLogin();
    }, function (e) {
      ROOT.replaceChildren(h('div', { class: 'ya-auth' }, h('div', { class: 'ya-auth-card' }, h('h1', { text: 'Yuzu AI' }), errorEl(e, boot))));
    });
  }

  boot();
})();
