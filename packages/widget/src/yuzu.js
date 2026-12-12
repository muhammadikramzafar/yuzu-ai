/*! Yuzu AI widget | MIT */
/*
 * Embeddable chat widget for the Yuzu AI API (spec/api.md).
 *   <script src="https://example.com/yuzu/widget.js" defer></script>
 * One dependency-free file: a safe markdown parser (AST -> DOM, never innerHTML),
 * then the UI, mounted in an open shadow root so no CSS leaks either way.
 */
(function () {
  'use strict';

  // currentScript is only set while the script first runs, so capture it now
  var SCRIPT = typeof document !== 'undefined' ? document.currentScript : null;

  /* ------------------------------------------------------------------ */
  /* Markdown: string -> AST (pure, testable in Node)                    */
  /* ------------------------------------------------------------------ */

  /** Returns the URL if it is http(s), mailto, tel or a same-site path like /contact; otherwise null. */
  function safeUrl(url) {
    if (typeof url !== 'string') return null;
    var u = url.trim();
    if (!u || u.length > 2048) return null;
    // Browsers ignore control characters and whitespace inside schemes ("java\nscript:")
    if (/[\u0000- \u007f-\u009f]/.test(u)) return null;
    var m = /^([a-z][a-z0-9+.\-]*):/i.exec(u);
    if (m) {
      var scheme = m[1].toLowerCase();
      if (scheme === 'http' || scheme === 'https') return /^https?:\/\/[^\/\\]/i.test(u) ? u : null;
      return scheme === 'mailto' || scheme === 'tel' ? u : null;
    }
    return /^\/(?![\/\\])/.test(u) ? u : null; // not //host or /\host
  }

  // Hosts a reply may link to (GET /config link_hosts); null = any (an older server that doesn't send them)
  var LINK_HOSTS = null;

  function setLinkHosts(list, own) {
    if (!Array.isArray(list)) {
      LINK_HOSTS = null;
      return;
    }
    LINK_HOSTS = list.concat(own ? [own] : []).filter(function (h) {
      return typeof h === 'string' && h !== '';
    }).map(function (h) {
      return h.toLowerCase().replace(/\.$/, '');
    });
  }

  /** The lower-case host of an http(s) URL, as the browser reads it ("a.com@evil.com" is evil.com); else null. */
  function linkHost(url) {
    if (!/^https?:/i.test(url || '')) return null;
    try {
      return new URL(url).hostname.toLowerCase().replace(/\.$/, '') || null;
    } catch (e) {
      return null;
    }
  }

  /** A safe URL the reply may make clickable: same-site paths, mailto, tel, and http(s) on an allowed host. */
  function linkAllowed(href) {
    if (!/^https?:/i.test(href)) return true; // safeUrl already limited the rest to /path, mailto: and tel:
    if (LINK_HOSTS === null) return true;
    var host = linkHost(href);
    return !!host && LINK_HOSTS.indexOf(host) >= 0;
  }

  /** How an external link shows as text: its label plus the domain, so the visitor sees where it would go. */
  function offsiteText(label, href) {
    var host = linkHost(href) || '';
    return host && label.toLowerCase().indexOf(host) < 0 ? label + ' (' + host + ')' : label;
  }

  var ESCAPABLE = /[\\`*_\[\]()<>#!|~+.\-]/;
  var WORD = /[A-Za-z0-9؀-ۿ]/;

  function pushText(out, text) {
    var last = out[out.length - 1];
    if (last && last.type === 'text') last.text += text;
    else out.push({ type: 'text', text: text });
  }

  /** Inline markdown: **bold**, *em*, _em_, `code`, [text](url), <url>, bare https URLs, line breaks. */
  function parseInline(s) {
    var out = [];
    var buf = '';
    var i = 0;
    var n = s.length;
    var m, j;
    function flush() {
      if (buf) pushText(out, buf);
      buf = '';
    }
    while (i < n) {
      var c = s[i];
      if (c === '\\' && i + 1 < n && ESCAPABLE.test(s[i + 1])) {
        buf += s[i + 1];
        i += 2;
        continue;
      }
      if (c === '\n') {
        flush();
        out.push({ type: 'br' });
        i++;
        continue;
      }
      if (c === '`') {
        j = s.indexOf('`', i + 1);
        if (j > i + 1) {
          flush();
          out.push({ type: 'code', text: s.slice(i + 1, j) });
          i = j + 1;
          continue;
        }
      }
      if ((c === '*' || c === '_') && s[i + 1] === c) {
        j = s.indexOf(c + c, i + 2);
        if (j > i + 2 && s[i + 2] !== ' ' && s[j - 1] !== ' ') {
          flush();
          out.push({ type: 'strong', children: parseInline(s.slice(i + 2, j)) });
          i = j + 2;
          continue;
        }
      }
      if (c === '*' || c === '_') {
        j = s.indexOf(c, i + 1);
        // _ needs word boundaries so snake_case_names stay as they are
        var okLeft = c === '*' || i === 0 || !WORD.test(s[i - 1]);
        var okRight = j > 0 && (c === '*' || j + 1 >= n || !WORD.test(s[j + 1]));
        if (j > i + 1 && okLeft && okRight && s[i + 1] !== ' ' && s[j - 1] !== ' ' && s.slice(i + 1, j).indexOf('\n') < 0) {
          flush();
          out.push({ type: 'em', children: parseInline(s.slice(i + 1, j)) });
          i = j + 1;
          continue;
        }
      }
      if (c === '[') {
        // [label](url "title"), allowing one level of parentheses inside the url
        m = /^\[([^\[\]\n]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"\n]*")?\s*\)/.exec(s.slice(i));
        if (m) {
          flush();
          var href = safeUrl(m[2]);
          if (href && linkAllowed(href)) out.push({ type: 'link', href: href, children: parseInline(m[1]) });
          else if (href) pushText(out, offsiteText(m[1], href)); // another site: not clickable, domain shown
          else pushText(out, m[1]); // unsafe scheme: keep only the label, as plain text
          i += m[0].length;
          continue;
        }
      }
      if (c === '<') {
        m = /^<((?:https?:\/\/|mailto:|tel:)[^<>\s]+)>/i.exec(s.slice(i));
        if (m && safeUrl(m[1])) {
          flush();
          if (linkAllowed(m[1])) out.push({ type: 'link', href: m[1], children: [{ type: 'text', text: m[1].replace(/^(mailto|tel):/i, '') }] });
          else pushText(out, m[1]);
          i += m[0].length;
          continue;
        }
      }
      if ((c === 'h' || c === 'H') && (i === 0 || !/[A-Za-z0-9\/:@.]/.test(s[i - 1]))) {
        m = /^https?:\/\/[^\s<>"'`]+/i.exec(s.slice(i));
        if (m) {
          var url = m[0];
          // Trailing punctuation belongs to the sentence; keep ")" only when balanced
          for (;;) {
            var last = url[url.length - 1];
            if (/[.,;:!?'"*_]/.test(last)) url = url.slice(0, -1);
            else if (last === ')' && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) url = url.slice(0, -1);
            else break;
          }
          if (safeUrl(url)) {
            flush();
            if (linkAllowed(url)) out.push({ type: 'link', href: url, children: [{ type: 'text', text: url }] });
            else pushText(out, url);
            i += url.length;
            continue;
          }
        }
      }
      buf += c;
      i++;
    }
    flush();
    return out;
  }

  var LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  var FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/;
  var TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  function indentOf(ws) {
    return ws.replace(/\t/g, '    ').length;
  }

  function splitRow(line) {
    var t = line.trim().replace(/^\|/, '').replace(/(^|[^\\])\|$/, '$1');
    return t.split(/(?<!\\)\|/).map(function (cell) {
      return cell.trim().replace(/\\\|/g, '|');
    });
  }

  /** Lists with one nesting level; deeper items fold into the nested list. */
  function parseList(lines, i) {
    var first = LIST_RE.exec(lines[i]);
    var base = indentOf(first[1]);
    var ordered = /\d/.test(first[2]);
    var list = { type: 'list', ordered: ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
    var target = null; // the item that receives continuation lines
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        var next = i + 1 < lines.length ? LIST_RE.exec(lines[i + 1]) : null;
        if (next && indentOf(next[1]) >= base && (indentOf(next[1]) > base + 1 || /\d/.test(next[2]) === ordered)) {
          i++;
          continue;
        }
        break;
      }
      var m = LIST_RE.exec(line);
      if (m) {
        var ind = indentOf(m[1]);
        var isOrdered = /\d/.test(m[2]);
        if (ind <= base + 1) {
          if (ind < base || isOrdered !== ordered) break;
          target = { lines: [m[3]], sub: null };
          list.items.push(target);
          i++;
          continue;
        }
        var parent = list.items[list.items.length - 1];
        if (!parent.sub) parent.sub = { type: 'list', ordered: isOrdered, start: isOrdered ? parseInt(m[2], 10) : 1, items: [] };
        target = { lines: [m[3]], sub: null };
        parent.sub.items.push(target);
        i++;
        continue;
      }
      if (/^\s+\S/.test(line) && target) {
        target.lines.push(line.trim());
        i++;
        continue;
      }
      break;
    }
    function finish(l) {
      l.items = l.items.map(function (it) {
        return { children: parseInline(it.lines.join('\n')), sub: it.sub ? finish(it.sub) : null };
      });
      return l;
    }
    return { list: finish(list), next: i };
  }

  /** Block markdown -> array of nodes: p, h, code, list, table, quote, hr. */
  function parseMarkdown(src) {
    var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    var blocks = [];
    var para = [];
    var i = 0;
    var m;
    function flushPara() {
      if (para.length) blocks.push({ type: 'p', children: parseInline(para.join('\n')) });
      para = [];
    }
    while (i < lines.length) {
      var line = lines[i];
      if ((m = FENCE_RE.exec(line))) {
        flushPara();
        var fence = m[1];
        var code = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(fence) !== 0) code.push(lines[i++]);
        i++; // closing fence (or end of text)
        blocks.push({ type: 'code', lang: m[2].slice(0, 30), text: code.join('\n') });
        continue;
      }
      if (!line.trim()) {
        flushPara();
        i++;
        continue;
      }
      if ((m = /^ {0,3}(#{1,6})\s+(.*?)(\s+#+)?\s*$/.exec(line))) {
        flushPara();
        blocks.push({ type: 'h', level: Math.min(m[1].length, 3), children: parseInline(m[2]) });
        i++;
        continue;
      }
      if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        flushPara();
        blocks.push({ type: 'hr' });
        i++;
        continue;
      }
      if (LIST_RE.test(line)) {
        flushPara(); // a list may start right after a paragraph line ("Options:\n- a\n- b")
        var r = parseList(lines, i);
        blocks.push(r.list);
        i = r.next;
        continue;
      }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
        flushPara();
        var head = splitRow(line);
        var align = splitRow(lines[i + 1]).map(function (c) {
          return /^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:-/.test(c) ? 'left' : '';
        });
        var rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) {
          var cells = splitRow(lines[i++]);
          rows.push(head.map(function (_, k) {
            return parseInline(cells[k] || '');
          }));
        }
        blocks.push({ type: 'table', align: align, head: head.map(parseInline), rows: rows });
        continue;
      }
      if (/^ {0,3}>/.test(line)) {
        flushPara();
        var quote = [];
        while (i < lines.length && (m = /^ {0,3}>\s?(.*)$/.exec(lines[i]))) {
          quote.push(m[1]);
          i++;
        }
        blocks.push({ type: 'quote', children: parseMarkdown(quote.join('\n')) });
        continue;
      }
      para.push(line.trim());
      i++;
    }
    flushPara();
    return blocks;
  }

  /* ------------------------------------------------------------------ */
  /* Lead form helpers (pure; mirror spec/week4.md section 4)            */
  /* ------------------------------------------------------------------ */

  /** Phone -> E.164 ("+971501234567") or null. Local UAE numbers become +971. */
  function normalizePhone(raw) {
    var s = String(raw == null ? '' : raw).replace(/[\s\-()\[\]{}]/g, '');
    if (s.indexOf('00') === 0) s = '+' + s.slice(2);
    else if (/^05\d{8}$/.test(s) || /^0[2-9]\d{7}$/.test(s)) s = '+971' + s.slice(1);
    else if (/^5\d{8}$/.test(s)) s = '+971' + s;
    else if (/^971\d{8,9}$/.test(s)) s = '+' + s; // country code typed without "+"
    if (!/^\+\d{8,15}$/.test(s)) return null;
    return s.indexOf('+9715') === 0 && !/^\+9715[0-8]\d{7}$/.test(s) ? null : s;
  }

  /** E.164 -> readable: "+971 50 123 4567", "+971 4 123 4567"; others unchanged. */
  function formatPhone(p) {
    var m = /^\+971(5\d|[2-9])(\d{3})(\d{4})$/.exec(p || '');
    return m ? '+971 ' + m[1] + ' ' + m[2] + ' ' + m[3] : String(p || '');
  }

  /** Close to PHP FILTER_VALIDATE_EMAIL (ASCII, dotted domain), at most 190 chars. */
  function validEmail(s) {
    s = String(s == null ? '' : s);
    var at = s.lastIndexOf('@');
    var localPart = s.slice(0, at);
    return s.length <= 190 && at > 0 && localPart.length <= 64 && !/^\.|\.\.|\.$/.test(localPart) &&
      /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+$/.test(localPart) &&
      /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(s.slice(at + 1));
  }

  var FIELD_MAX = { text: 120, textarea: 500, email: 190, phone: 30 };

  function pick(obj, lang) {
    if (typeof obj === 'string') return obj;
    return obj && typeof obj === 'object' ? String(obj[lang] || obj.en || '') : '';
  }

  /**
   * config.leads.fields -> render plan, in order. Drops bad ids, unknown types, duplicates and
   * choices without options. control: input | textarea | segmented (<= 4 options) | select.
   */
  function planFields(fields, lang) {
    var seen = {};
    return (Array.isArray(fields) ? fields : []).map(function (f) {
      if (!f || !/^[a-z_]{1,32}$/.test(f.id) || seen[f.id] || !FIELD_MAX.hasOwnProperty(f.type) && f.type !== 'choice') return null;
      var p = { id: f.id, type: f.type, label: pick(f.label, lang) || f.id, required: !!f.required };
      if (f.type === 'choice') {
        p.options = (Array.isArray(f.options) ? f.options : []).filter(function (o) {
          return o && typeof o.value === 'string' && o.value;
        }).map(function (o) { return { value: o.value, label: pick(o.label, lang) || o.value }; });
        if (!p.options.length) return null;
        p.control = p.options.length > 4 ? 'select' : 'segmented';
      } else {
        p.control = f.type === 'textarea' ? 'textarea' : 'input';
        p.max = Math.min(f.max > 0 ? Math.floor(f.max) : FIELD_MAX[f.type], f.type === 'email' ? 190 : 2000);
      }
      seen[f.id] = 1;
      return p;
    }).filter(Boolean);
  }

  /** '' when fine, else the error kind: required | long | phone | email. */
  function checkField(p, value) {
    var v = String(value == null ? '' : value).trim();
    if (!v) return p.required ? 'required' : '';
    if (p.max && v.length > p.max) return 'long';
    if (p.type === 'phone' && !normalizePhone(v)) return 'phone';
    if (p.type === 'email' && !validEmail(v)) return 'email';
    if (p.options && !p.options.some(function (o) { return o.value === v; })) return 'required';
    return '';
  }

  var WHEN = {
    en: ['{t} today', '{t} tomorrow', '{d} {t}'],
    ar: ['اليوم الساعة {t}', 'غداً الساعة {t}', 'يوم {d} الساعة {t}']
  };

  /** next_open ISO time -> "9:00 today" / "9:00 tomorrow" / "Sun 9:00" in the business timezone. */
  function formatNextOpen(iso, lang, tz, now) {
    var d = new Date(iso);
    if (!iso || isNaN(d)) return '';
    lang = lang === 'ar' ? 'ar' : 'en';
    var loc = lang === 'ar' ? 'ar-AE' : 'en-GB';
    function fmt(date, o) {
      try {
        o.timeZone = tz || undefined;
        return new Intl.DateTimeFormat(loc, o).format(date);
      } catch (e) { // unknown timezone: use the visitor's
        delete o.timeZone;
        return new Intl.DateTimeFormat(loc, o).format(date);
      }
    }
    function day(date) { return fmt(date, { year: 'numeric', month: '2-digit', day: '2-digit' }); }
    var t = fmt(d, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).replace(/^[0٠](?=[0-9٠-٩])/, '');
    var n = now ? new Date(now) : new Date();
    var k = day(d) === day(n) ? 0 : day(d) === day(new Date(n.getTime() + 864e5)) ? 1 : 2;
    return WHEN[lang][k].replace('{t}', t).replace('{d}', fmt(d, { weekday: k === 2 && lang === 'ar' ? 'long' : 'short' }));
  }

  // Node (tests): export the pure functions and stop before touching the DOM
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      parseMarkdown: parseMarkdown, parseInline: parseInline, safeUrl: safeUrl, setLinkHosts: setLinkHosts, normalizePhone: normalizePhone,
      formatPhone: formatPhone, validEmail: validEmail, planFields: planFields, checkField: checkField, formatNextOpen: formatNextOpen
    };
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.Yuzu && window.Yuzu.__loaded) return; // script included twice

  /* ------------------------------------------------------------------ */
  /* Browser: settings, strings, helpers                                 */
  /* ------------------------------------------------------------------ */

  var STRINGS = {
    en: {
      open: 'Open chat', close: 'Close chat', newChat: 'New chat', send: 'Send',
      placeholder: 'Type your message…', copy: 'Copy', copied: 'Copied', copyCode: 'Copy code',
      helpful: 'Helpful', notHelpful: 'Not helpful', retry: 'Retry',
      error: 'Something went wrong. Please try again.',
      offline: "You're offline. Check your connection and try again.",
      powered: 'Powered by Yuzu AI', disclaimer: 'AI answers can be wrong; check important details.',
      whatsapp: 'WhatsApp', contact: 'Contact us', typing: 'Typing…', subtitle: 'AI assistant',
      left: ' characters left', you: 'You said', bot: 'Reply', suggestions: 'Suggested questions',
      menu: 'Menu', callback: 'Request a callback', waTalk: 'Talk on WhatsApp', del: 'Delete my chat',
      delAsk: "Delete this chat and any details you left here? This can't be undone.", delYes: 'Delete', cancel: 'Cancel',
      deleted: 'Your chat has been deleted.', leave: 'Leave your details',
      leadTitle: 'Leave your details and the team will get back to you.', leadSend: 'Send details', sendingL: 'Sending…',
      notNow: 'Not now', leadSent: 'Details sent', choose: 'Choose…', required: 'required',
      leadConsent: 'I agree that {site} may contact me about my request and store these details as described in the [privacy policy].',
      e_required: 'Please fill in this field.', e_choice: 'Please choose an option.',
      e_phone: 'Please enter a valid mobile number, e.g. 050 123 4567.', e_email: 'Please enter a valid email address.',
      e_long: 'Please keep this under {n} characters.', e_consent: 'Please tick the box to continue.',
      ref: 'Your reference: {ref}', closedAt: "We're closed now — we reply from {when}.",
      closed: "We're closed now — we'll reply as soon as we open.",
      notice: "Chats are stored for {days} to improve answers. Don't share sensitive personal data.",
      notice0: "Chats are stored to improve answers. Don't share sensitive personal data.", agree: 'Agree and start', policy: 'Privacy policy'
    },
    ar: {
      open: 'فتح المحادثة', close: 'إغلاق المحادثة', newChat: 'محادثة جديدة', send: 'إرسال',
      placeholder: 'اكتب رسالتك…', copy: 'نسخ', copied: 'تم النسخ', copyCode: 'نسخ الكود',
      helpful: 'مفيد', notHelpful: 'غير مفيد', retry: 'إعادة المحاولة',
      error: 'حدث خطأ ما. يرجى المحاولة مرة أخرى.',
      offline: 'أنت غير متصل بالإنترنت. تحقّق من الاتصال وحاول مرة أخرى.',
      powered: 'مدعوم من Yuzu AI', disclaimer: 'قد تخطئ إجابات الذكاء الاصطناعي؛ تحقّق من التفاصيل المهمة.',
      whatsapp: 'واتساب', contact: 'تواصل معنا', typing: 'يكتب…', subtitle: 'مساعد ذكي',
      left: ' حرفاً متبقياً', you: 'رسالتك', bot: 'الرد', suggestions: 'أسئلة مقترحة',
      menu: 'القائمة', callback: 'اطلب معاودة الاتصال', waTalk: 'تحدّث معنا عبر واتساب', del: 'احذف محادثتي',
      delAsk: 'هل تريد حذف هذه المحادثة وأي بيانات تركتها هنا؟ لا يمكن التراجع عن ذلك.', delYes: 'حذف', cancel: 'إلغاء',
      deleted: 'تم حذف محادثتك.', leave: 'اترك بياناتك',
      leadTitle: 'اترك بياناتك وسيتواصل معك الفريق قريباً.', leadSend: 'إرسال البيانات', sendingL: 'جارٍ الإرسال…',
      notNow: 'ليس الآن', leadSent: 'تم إرسال البيانات', choose: 'اختر…', required: 'مطلوب',
      leadConsent: 'أوافق على أن تتواصل معي {site} بخصوص طلبي، وأن تحتفظ بهذه البيانات وفق ما هو موضّح في [سياسة الخصوصية].',
      e_required: 'يرجى تعبئة هذا الحقل.', e_choice: 'يرجى اختيار أحد الخيارات.',
      e_phone: 'يرجى إدخال رقم جوال صحيح، مثل 050 123 4567.', e_email: 'يرجى إدخال بريد إلكتروني صحيح.',
      e_long: 'يرجى ألا يتجاوز النص {n} حرفاً.', e_consent: 'يرجى وضع علامة في المربع للمتابعة.',
      ref: 'رقمك المرجعي: {ref}', closedAt: 'نحن خارج أوقات العمل الآن، وسنرد عليك {when}.',
      closed: 'نحن خارج أوقات العمل الآن، وسنرد عليك فور عودتنا.',
      notice: 'تُحفظ المحادثات لمدة {days} لتحسين الإجابات. يرجى عدم مشاركة أي بيانات شخصية حساسة.',
      notice0: 'تُحفظ المحادثات لتحسين الإجابات. يرجى عدم مشاركة أي بيانات شخصية حساسة.', agree: 'موافق، لنبدأ', policy: 'سياسة الخصوصية'
    }
  };

  var ICONS = {
    chat: 'M21 12a8.5 8.5 0 0 1-12.3 7.6L3.5 21l1.4-5A8.5 8.5 0 1 1 21 12z',
    close: 'M6 6l12 12M18 6L6 18',
    reset: 'M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5M3.5 3.5v5h5',
    send: 'M5 12h14M13 6l6 6-6 6',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
    check: 'M5 12.5l4.5 4.5L19.5 7',
    up: 'M7 10.5V20H4v-9.5h3zm0 0L11 3a2.3 2.3 0 0 1 3.2 2.6L13.3 10H19a2 2 0 0 1 2 2.4l-1.5 6A2 2 0 0 1 17.6 20H7',
    mail: 'M3.5 6h17v12h-17zM4 7l8 6 8-6',
    link: 'M7 17L17 7M8.5 7H17v8.5',
    retry: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
    dots: 'M12 5h.01M12 12h.01M12 19h.01',
    clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5V12l3 2',
    phone: 'M5 3.5h3.5l2 5-2.5 1.5a11 11 0 0 0 6 6l1.5-2.5 5 2V19a2 2 0 0 1-2 2A17 17 0 0 1 3 5.5a2 2 0 0 1 2-2z',
    trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3'
  };

  var script = SCRIPT || document.querySelector('script[src*="widget.js"],script[src*="yuzu.js"]');
  function attr(name) {
    var v = script && script.getAttribute('data-' + name);
    return v == null ? '' : String(v).trim();
  }

  // API base: data-api, else the folder the script was loaded from
  function apiBase() {
    try {
      var custom = attr('api');
      if (custom) return new URL(custom.replace(/\/?$/, '/'), location.href).href;
      if (script && script.src) return new URL('.', script.src).href;
    } catch (e) { /* fall through */ }
    return new URL('/yuzu/', location.href).href;
  }

  // data-lang, else <html lang>, else the browser language
  function pickLang() {
    var a = attr('lang').toLowerCase();
    if (a === 'en' || a === 'ar') return a;
    var html = (document.documentElement.getAttribute('lang') || '').toLowerCase();
    if (html) return html.indexOf('ar') === 0 ? 'ar' : 'en';
    return String(navigator.language || 'en').toLowerCase().indexOf('ar') === 0 ? 'ar' : 'en';
  }

  var BASE = apiBase();
  var LANG = pickLang();
  var T = STRINGS[LANG];
  var STORE_KEY = 'yuzu.v1:' + location.host;
  var MAX_SAVED = 30;

  /** el('div', {cls: 'x', onclick: fn}, child...). Text is only ever set as text nodes. */
  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      for (var k in props) {
        if (!Object.prototype.hasOwnProperty.call(props, k) || props[k] == null || props[k] === false) continue;
        if (k.indexOf('on') === 0) node.addEventListener(k.slice(2), props[k]);
        else if (k === 'text') node.textContent = props[k];
        else node.setAttribute(k === 'cls' ? 'class' : k, props[k] === true ? '' : props[k]);
      }
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function icon(name, cls) {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (cls) svg.setAttribute('class', cls);
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', ICONS[name]);
    svg.appendChild(path);
    return svg;
  }

  // The Yuzu mark: a yuzu fruit shaped like a chat bubble, with a leaf. Fixed brand colours.
  function logo() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('class', 'yz-logo');
    [
      ['M16.5 7.5a10.5 10.5 0 1 1-7.9 17.4L4 27l1.6-5A10.5 10.5 0 0 1 16.5 7.5z', '#FACC15'],
      ['M12.2 12.6a5.6 5.6 0 0 1 3.6-2', 'none', '#FEF08A'],
      ['M17.6 8.1c.3-2.9 2.6-5 5.8-5.1-.2 3.1-2.6 5.3-5.8 5.1z', '#84CC16'],
      ['M17.6 8.1c1.1-1.6 2.6-2.8 4.4-3.6', 'none', '#3F6212']
    ].forEach(function (d) {
      var path = document.createElementNS(NS, 'path');
      path.setAttribute('d', d[0]);
      path.setAttribute('fill', d[1]);
      path.setAttribute('stroke', d[2] || 'none');
      if (d[2]) { path.setAttribute('stroke-width', '1.4'); path.setAttribute('stroke-linecap', 'round'); }
      svg.appendChild(path);
    });
    return svg;
  }

  function iconButton(name, label, onclick, cls) {
    return el('button', { type: 'button', cls: 'yz-icon-btn ' + (cls || ''), 'aria-label': label, title: label, onclick: onclick }, icon(name));
  }

  /** Readable text colour (white or near-black) for a #rrggbb background, by WCAG contrast. */
  function contrastOn(hex) {
    var n = parseInt(hex.slice(1), 16);
    var ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    var lum = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#15151a';
  }

  function emit(name, detail) {
    try {
      window.dispatchEvent(new CustomEvent(name, { detail: detail }));
    } catch (e) { /* very old browsers */ }
  }

  function load() {
    try {
      var data = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (data && Array.isArray(data.messages)) {
        return { conversation: data.conversation || null, messages: data.messages, lead: !!data.lead, auto: !!data.auto, consent: !!data.consent };
      }
    } catch (e) { /* storage blocked or corrupt */ }
    return { conversation: null, messages: [] };
  }

  function save(state) {
    try {
      // lead/auto/consent belong to this conversation: a saved lead, the one-time auto-open, /consent
      localStorage.setItem(STORE_KEY, JSON.stringify({ conversation: state.conversation, messages: state.messages.slice(-MAX_SAVED),
        lead: !!state.lead, auto: !!state.auto, consent: !!state.consent }));
    } catch (e) { /* storage full or blocked */ }
  }

  function forget() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch (e) { /* ignore */ }
  }

  function api(path, body) {
    var opts = { method: body ? 'POST' : 'GET', credentials: 'omit', headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    return fetch(BASE + path, opts);
  }

  function fmt(str, vars) {
    return str.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] != null ? vars[k] : m; });
  }

  function copyText(text, root) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise(function (resolve, reject) {
      var ta = el('textarea', { cls: 'yz-offscreen', 'aria-hidden': 'true' });
      ta.value = text;
      root.appendChild(ta);
      ta.select();
      var ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (e) { /* ignore */ }
      root.removeChild(ta);
      if (ok) resolve();
      else reject(new Error('copy failed'));
    });
  }

  /* ------------------------------------------------------------------ */
  /* AST -> DOM (createElement / textContent only)                       */
  /* ------------------------------------------------------------------ */

  function renderInline(nodes, parent) {
    nodes.forEach(function (n) {
      if (n.type === 'text') parent.appendChild(document.createTextNode(n.text));
      else if (n.type === 'br') parent.appendChild(el('br'));
      else if (n.type === 'code') parent.appendChild(el('code', { text: n.text }));
      else if (n.type === 'strong' || n.type === 'em') renderInline(n.children, parent.appendChild(el(n.type)));
      else if (n.type === 'link') {
        var href = safeUrl(n.href); // checked again at render time
        if (!href) renderInline(n.children, parent);
        else if (!linkAllowed(href)) {
          renderInline(n.children, parent);
          var host = linkHost(href);
          if (host) parent.appendChild(document.createTextNode(' (' + host + ')'));
        } else renderInline(n.children, parent.appendChild(el('a', { href: href, target: '_blank', rel: 'noopener noreferrer nofollow' })));
      }
    });
    return parent;
  }

  function renderList(b) {
    var list = el(b.ordered ? 'ol' : 'ul', { start: b.ordered && b.start !== 1 ? String(b.start) : null });
    b.items.forEach(function (it) {
      var li = renderInline(it.children, el('li', { dir: 'auto' }));
      if (it.sub) li.appendChild(renderList(it.sub));
      list.appendChild(li);
    });
    return list;
  }

  function cellStyle(align) {
    return align ? 'text-align:' + align : null;
  }

  function renderBlocks(blocks, parent, onCopy) {
    blocks.forEach(function (b) {
      if (b.type === 'p') parent.appendChild(renderInline(b.children, el('p', { dir: 'auto' })));
      else if (b.type === 'h') parent.appendChild(renderInline(b.children, el('p', { cls: 'yz-h yz-h' + b.level, dir: 'auto' })));
      else if (b.type === 'hr') parent.appendChild(el('hr'));
      else if (b.type === 'quote') parent.appendChild(renderBlocks(b.children, el('blockquote', { dir: 'auto' }), onCopy));
      else if (b.type === 'list') parent.appendChild(renderList(b));
      else if (b.type === 'code') {
        var btn = el('button', { type: 'button', cls: 'yz-code-copy', 'aria-label': T.copyCode }, icon('copy'), el('span', { text: T.copy }));
        btn.addEventListener('click', function () { onCopy(b.text, btn); });
        parent.appendChild(el('div', { cls: 'yz-code', dir: 'ltr' },
          el('div', { cls: 'yz-code-head' }, el('span', { text: b.lang || 'code' }), btn),
          el('pre', null, el('code', { text: b.text }))));
      } else if (b.type === 'table') {
        var headRow = el('tr');
        b.head.forEach(function (cell, k) {
          headRow.appendChild(renderInline(cell, el('th', { dir: 'auto', style: cellStyle(b.align[k]) })));
        });
        var tbody = el('tbody');
        b.rows.forEach(function (row) {
          var tr = tbody.appendChild(el('tr'));
          row.forEach(function (cell, k) {
            tr.appendChild(renderInline(cell, el('td', { dir: 'auto', style: cellStyle(b.align[k]) })));
          });
        });
        parent.appendChild(el('div', { cls: 'yz-table' }, el('table', null, el('thead', null, headRow), tbody)));
      }
    });
    return parent;
  }

  /* ------------------------------------------------------------------ */
  /* Styles (all inside the shadow root)                                 */
  /* ------------------------------------------------------------------ */

  var CSS = [
    ':host{all:initial}',
    '.yz{--bg:#fff;--soft:#FAFAFA;--bot:#F4F4F5;--text:#09090B;--muted:#52525B;--line:#E4E4E7;--err:#FEF2F2;--danger:#DC2626;--ease:cubic-bezier(.2,.7,.2,1);--fast:180ms;--shadow:0 20px 25px rgba(0,0,0,.15),0 4px 6px rgba(0,0,0,.1);',
    'font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",Tahoma,"Helvetica Neue",Arial,sans-serif;color:var(--text);-webkit-font-smoothing:antialiased;text-align:start}',
    '@media (prefers-color-scheme:dark){.yz:not(.yz-light){--bg:#111114;--soft:#18181B;--bot:#18181B;--text:#FAFAFA;--muted:#A1A1AA;--line:#27272A;--err:#2A1215;--brand-ink:var(--brand-ink-dark);--shadow:0 20px 25px rgba(0,0,0,.5),0 0 0 1px #27272A}}',
    '.yz.yz-dark{--bg:#111114;--soft:#18181B;--bot:#18181B;--text:#FAFAFA;--muted:#A1A1AA;--line:#27272A;--err:#2A1215;--brand-ink:var(--brand-ink-dark);--shadow:0 20px 25px rgba(0,0,0,.5),0 0 0 1px #27272A}',
    '.yz *,.yz *::before,.yz *::after{box-sizing:border-box}',
    ':where(.yz) button{font:inherit;color:inherit;cursor:pointer;border:0;background:none;margin:0}',
    '.yz svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round;flex:none}',
    '.yz :focus-visible{outline:2px solid var(--brand-ink);outline-offset:2px}',
    '.yz-head :focus-visible,.yz-launcher:focus-visible{outline-color:var(--on-brand)}',
    '.yz-launcher{position:fixed;bottom:20px;right:20px;z-index:2147483646;width:58px;height:58px;border-radius:50%;background:var(--brand)!important;color:var(--on-brand)!important;display:grid;place-items:center;box-shadow:0 10px 15px rgba(0,0,0,.15),0 4px 6px rgba(0,0,0,.1);transition:transform var(--fast) var(--ease),box-shadow var(--fast) var(--ease)}',
    '.yz-launcher:hover{transform:translateY(-1px);box-shadow:0 20px 25px rgba(0,0,0,.18),0 4px 6px rgba(0,0,0,.1)}',
    '.yz-launcher svg{width:26px;height:26px}',
    '.yz-left .yz-launcher{right:auto;left:20px}',
    '.yz-panel{position:fixed;bottom:90px;right:20px;z-index:2147483647;width:380px;height:600px;max-height:calc(100vh - 110px);display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow);overflow:hidden;opacity:0;transform:translateY(12px);transform-origin:bottom right;transition:opacity var(--fast) var(--ease),transform var(--fast) var(--ease)}',
    '.yz-left .yz-panel{right:auto;left:20px;transform-origin:bottom left}',
    '.yz-panel.yz-shown{opacity:1;transform:none}',
    '.yz-panel[hidden]{display:none}',
    '.yz-inline{height:100%}',
    '.yz-inline .yz-panel{position:relative;inset:auto;width:100%;height:100%;min-height:520px;max-height:none;opacity:1;transform:none;box-shadow:none;z-index:auto}',
    '@media (max-width:639px){.yz-float .yz-panel{inset:0;width:100%;height:100%;max-height:none;border-radius:0;border:0}.yz-float.yz-is-open .yz-launcher{display:none}}',
    // The open chat reads as its own window: the page dims behind it, the panel gets a clear edge and depth
    '.yz-backdrop{position:fixed;inset:0;z-index:2147483645;background:rgba(9,9,11,.45);opacity:0;pointer-events:none;transition:opacity var(--fast) var(--ease)}',
    '.yz-is-open .yz-backdrop{opacity:1;pointer-events:auto}',
    '.yz-float .yz-panel{box-shadow:0 24px 60px rgba(0,0,0,.28),0 0 0 1px var(--line)}',
    '.yz-float.yz-dark .yz-panel{box-shadow:0 30px 80px rgba(0,0,0,.75),0 0 0 1px #3F3F46}',
    '@media (prefers-color-scheme:dark){.yz-float:not(.yz-light) .yz-panel{box-shadow:0 30px 80px rgba(0,0,0,.75),0 0 0 1px #3F3F46}}',
    // Phones: a full-screen sheet that slides up, clear of the notch and the home bar
    '@media (max-width:639px){.yz-float .yz-panel{transform:translateY(32px);box-shadow:none;padding-bottom:env(safe-area-inset-bottom)}.yz-float .yz-panel.yz-shown{transform:none}.yz-float .yz-head{padding-top:calc(12px + env(safe-area-inset-top));min-height:64px}.yz-float .yz-backdrop{background:rgba(9,9,11,.7)}}',
    '.yz-head{display:flex;align-items:center;gap:10px;padding:12px 10px 12px 14px;background:var(--brand);color:var(--on-brand)}',
    '[dir="rtl"] .yz-head{padding:12px 14px 12px 10px}',
    '.yz-avatar{width:36px;height:36px;border-radius:50%;display:grid;place-items:center;background:#0B0D10;flex:none}',
    '.yz-avatar svg{width:20px;height:20px}',
    '.yz .yz-logo{fill:none;stroke:none}',
    '.yz-avatar .yz-logo{width:26px;height:26px}',
    '.yz-launcher .yz-logo{width:42px;height:42px;padding:5px;border-radius:50%;background:#0B0D10}',
    '.yz-title{flex:1;min-width:0;line-height:1.25}',
    '.yz-title b{display:block;font-size:16px;font-weight:600;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.yz-title span{font-size:12.5px;opacity:.85}',
    '.yz-icon-btn{width:36px;height:36px;border-radius:8px;display:inline-grid;place-items:center;opacity:.9;transition:background-color var(--fast) var(--ease),opacity var(--fast) var(--ease)}',
    '.yz-icon-btn:hover{opacity:1;background:rgba(127,127,127,.18)}',
    '.yz-log{flex:1;overflow-y:auto;padding:16px 14px 8px;display:flex;flex-direction:column;gap:12px;overscroll-behavior:contain}',
    '.yz-msg{display:flex;flex-direction:column;align-items:flex-start;max-width:100%}',
    '.yz-user{align-items:flex-end}',
    '.yz-bubble{max-width:88%;padding:10px 13px;border-radius:10px;background:var(--bot);overflow-wrap:anywhere}',
    '.yz-bot .yz-bubble{border-start-start-radius:4px}',
    '.yz-user .yz-bubble{background:var(--brand);color:var(--on-brand);border-start-end-radius:4px;white-space:pre-wrap}',
    '.yz-error .yz-bubble{background:var(--err);border:1px solid rgba(220,38,38,.35)}',
    '.yz-bubble p{margin:0 0 .55em}.yz-bubble>:last-child,.yz-bubble li>:last-child{margin-bottom:0}',
    '.yz-bubble .yz-h{font-weight:700}.yz-bubble .yz-h1{font-size:1.08em}',
    '.yz-bubble ul,.yz-bubble ol{margin:0 0 .55em;padding-inline-start:1.3em}.yz-bubble li{margin:.15em 0}',
    '.yz-bubble a{color:inherit;text-decoration:underline;text-underline-offset:2px}',
    '.yz-bubble code{font:13px/1.45 "JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:rgba(127,127,127,.16);padding:.1em .35em;border-radius:4px}',
    '.yz-bubble hr{border:0;border-top:1px solid var(--line);margin:.7em 0}',
    '.yz-bubble blockquote{margin:0 0 .55em;padding-inline-start:.8em;border-inline-start:3px solid var(--line);color:var(--muted)}',
    '.yz-code{margin:0 0 .6em;border-radius:6px;overflow:hidden;background:#09090B;color:#FAFAFA;border:1px solid #27272A;text-align:left}',
    '.yz-code-head{display:flex;justify-content:space-between;align-items:center;padding:4px 6px 4px 12px;font:12px "JetBrains Mono",ui-monospace,Consolas,monospace;color:#A1A1AA;background:#18181B;border-bottom:1px solid #27272A}',
    '.yz-code-copy{display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;font-size:12px;color:#D4D4D8!important;transition:background-color var(--fast) var(--ease)}',
    '.yz-code-copy:hover{background:rgba(255,255,255,.1)}.yz-code-copy svg{width:14px;height:14px}',
    '.yz-code pre{margin:0;padding:10px 12px;overflow-x:auto}.yz-code pre code{background:none;padding:0;color:inherit;white-space:pre}',
    '.yz-table{overflow-x:auto;margin:0 0 .6em}.yz-table table{border-collapse:collapse;font-size:13.5px}',
    '.yz-table th,.yz-table td{border:1px solid var(--line);padding:5px 8px;text-align:start;vertical-align:top}.yz-table th{background:rgba(127,127,127,.1)}',
    '.yz-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;max-width:92%}',
    '.yz-chip{display:inline-flex;align-items:center;gap:6px;padding:6px 11px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--text)!important;font-size:13px;line-height:1.3;text-decoration:none;text-align:start;cursor:pointer;transition:border-color var(--fast) var(--ease),background-color var(--fast) var(--ease)}',
    '.yz-chip:hover{border-color:var(--brand);background:var(--soft)}.yz-chip svg{width:14px;height:14px}',
    '.yz-chip.yz-primary{background:var(--brand);color:var(--on-brand)!important;border-color:transparent}',
    '.yz-actions{display:flex;gap:2px;margin-top:4px;color:var(--muted)}',
    '.yz-actions .yz-icon-btn{width:30px;height:30px;border-radius:8px}.yz-actions svg{width:16px;height:16px}',
    '.yz-actions [aria-pressed="true"]{color:var(--brand-ink);opacity:1}.yz-actions [aria-pressed="true"] path{fill:currentColor;fill-opacity:.2}',
    '.yz-down svg{transform:rotate(180deg)}',
    '.yz-starters{display:flex;flex-wrap:wrap;gap:6px;padding:0 14px 10px}',
    '.yz-starters[hidden],.yz-typing[hidden]{display:none}',
    '.yz-typing{display:inline-flex;gap:4px;padding:13px 14px;border-radius:10px;border-start-start-radius:4px;background:var(--bot);align-self:flex-start}',
    '.yz-typing i{width:7px;height:7px;border-radius:50%;background:var(--muted);animation:yz-blink 1.2s infinite ease-in-out}',
    '.yz-typing i:nth-child(2){animation-delay:.15s}.yz-typing i:nth-child(3){animation-delay:.3s}',
    '@keyframes yz-blink{0%,80%,100%{opacity:.3;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}',
    '.yz-form{padding:10px 12px 8px;border-top:1px solid var(--line);background:var(--bg)}',
    '.yz-row{display:flex;align-items:flex-end;gap:8px;padding:5px;padding-inline-start:12px;border:1px solid var(--line);border-radius:10px;background:var(--soft);transition:border-color var(--fast) var(--ease),box-shadow var(--fast) var(--ease)}',
    '.yz-row:focus-within{border-color:var(--brand);box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 22%,transparent)}',
    '.yz-input{flex:1;min-width:0;resize:none;border:0;outline:0!important;background:transparent;color:var(--text);font:inherit;line-height:1.45;padding:6px 0;max-height:140px;min-height:34px;height:34px}',
    '.yz-input::placeholder{color:var(--muted)}.yz-input:disabled{opacity:.6}',
    '.yz-send{width:36px;height:36px;border-radius:8px;display:grid;place-items:center;background:var(--brand)!important;color:var(--on-brand)!important;flex:none;transition:opacity var(--fast) var(--ease)}',
    '.yz-send:disabled{opacity:.45;cursor:default}',
    '[dir="rtl"] .yz-send svg{transform:scaleX(-1)}',
    '.yz-meta{display:flex;justify-content:space-between;gap:8px;margin-top:6px;font-size:11.5px;color:var(--muted);line-height:1.35}',
    '.yz-count{white-space:nowrap}.yz-count.yz-over{color:var(--danger);font-weight:600}',
    '.yz-powered{text-align:center;font-size:11px;color:var(--muted);padding:0 0 8px;background:var(--bg)}',
    '.yz-sr,.yz-offscreen{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0;margin:-1px}',
    '.yz-panel{--top:62px}.yz-menu{position:absolute;top:var(--top);inset-inline-end:10px;z-index:5;min-width:210px;padding:6px;background:var(--bg);color:var(--text);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow)}',
    '.yz-menu[hidden],.yz-form[hidden],.yz-gate[hidden]{display:none}',
    '.yz-mi{display:flex;width:100%;align-items:center;gap:10px;padding:9px 10px;border-radius:8px;text-align:start;font-size:14px;transition:background-color var(--fast) var(--ease)}',
    '.yz-mi:hover,.yz-mi:focus{background:var(--bot);outline:0}.yz-mi:focus-visible{outline:2px solid var(--brand-ink);outline-offset:-2px}.yz-mi.yz-danger{color:var(--danger)}',
    '.yz-dots svg{stroke-width:3.2}',
    '.yz-hours{display:flex;align-items:center;gap:8px;padding:7px 14px;font-size:12.5px;line-height:1.35;color:var(--muted);background:var(--soft);border-bottom:1px solid var(--line)}.yz-hours svg{width:15px;height:15px}',
    '.yz-note{font-size:12px;line-height:1.45;color:var(--muted);text-align:center;padding:0 10px}',
    '.yz-card{align-self:stretch;display:flex;flex-direction:column;gap:12px;padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--bg);scroll-margin:12px}',
    '.yz-card>p{margin:0;font-weight:600}.yz-card fieldset{border:0;margin:0;padding:0;min-width:0}',
    '.yz-lbl{display:block;font-size:13px;font-weight:600;margin-bottom:5px;padding:0}.yz-req{color:var(--danger);margin-inline-start:3px}',
    '.yz-in{display:block;width:100%;border:1px solid var(--line);border-radius:10px;background:var(--soft);color:var(--text);font:inherit;font-size:16px;padding:8px 11px;outline:0;transition:border-color var(--fast) var(--ease),box-shadow var(--fast) var(--ease)}',
    'textarea.yz-in{resize:vertical;min-height:70px}.yz .yz-in:focus-visible{outline:0}.yz-gate a{color:var(--text)}.yz-in:focus{border-color:var(--brand-ink);box-shadow:0 0 0 3px color-mix(in srgb,var(--brand) 25%,transparent)}',
    '.yz-in[aria-invalid="true"]{border-color:var(--danger)}.yz-ferr{color:var(--danger);font-size:12.5px;margin-top:4px}.yz-ferr:empty{display:none}',
    '.yz-seg{display:flex;flex-wrap:wrap;gap:6px}.yz-opt{position:relative;flex:1 1 auto;cursor:pointer}[dir="rtl"] .yz-in[dir="ltr"]{text-align:right}',
    '.yz-opt span{display:block;padding:8px 12px;border:1px solid var(--line);border-radius:10px;text-align:center;font-size:14px;background:var(--soft);transition:background-color var(--fast) var(--ease),border-color var(--fast) var(--ease)}',
    '.yz-opt input:checked+span{background:var(--brand);color:var(--on-brand);border-color:transparent;font-weight:600}.yz-opt input:focus-visible+span{outline:2px solid var(--brand-ink);outline-offset:2px}',
    '.yz-check{display:flex;gap:9px;align-items:flex-start;font-size:12.5px;line-height:1.45;color:var(--muted)}.yz-check input{width:18px;height:18px;margin:1px 0 0;flex:none;accent-color:var(--brand-ink)}.yz-check a{color:inherit}',
    '.yz-btns{display:flex;flex-wrap:wrap;gap:8px}',
    '.yz-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:9px 16px;border-radius:10px;font-size:14px;font-weight:600;background:var(--brand)!important;color:var(--on-brand)!important;transition:opacity var(--fast) var(--ease)}',
    '.yz-btn.yz-ghost{background:transparent!important;color:var(--text)!important;border:1px solid var(--line)}.yz-btn.yz-red{background:var(--danger)!important;color:#fff!important}.yz-btn:disabled{opacity:.55;cursor:default}',
    '.yz-done{display:flex;align-items:center;gap:8px;font-size:13.5px;color:var(--muted)}',
    '.yz-gate{display:flex;flex-direction:column;gap:10px;padding:12px;border-top:1px solid var(--line);font-size:13px;line-height:1.45;color:var(--muted)}',
    '.yz-hp{position:absolute!important;left:-10000px;top:0;width:1px;height:1px;overflow:hidden}',
    '@media (prefers-reduced-motion:reduce){.yz *{transition:none!important;animation:none!important}}'
  ].join('\n');

  /* ------------------------------------------------------------------ */
  /* Widget                                                              */
  /* ------------------------------------------------------------------ */

  var pending = { open: false, send: [] }; // API calls made before the config arrived
  var widget = null;

  window.Yuzu = {
    __loaded: true,
    open: function () { if (widget) widget.open(); else pending.open = true; },
    close: function () { if (widget) widget.close(); else pending.open = false; },
    toggle: function () { if (widget) widget.toggle(); else pending.open = !pending.open; },
    send: function (text) { if (widget) widget.send(text); else pending.send.push(text); },
    reset: function () { if (widget) widget.reset(); else forget(); }
  };

  function Widget(config) {
    var a = config.assistant || {};
    var max = (config.limits && config.limits.max_input_chars) || 2000;
    var color = /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#FACC15';
    var onBrand = contrastOn(color);
    var inlineSel = attr('inline');
    var target = null;
    try {
      target = inlineSel ? document.querySelector(inlineSel) : null;
    } catch (e) { /* bad selector: float instead */ }
    var inline = !!target;
    var position = (attr('position') || a.position) === 'left' ? 'left' : 'right';
    // auto follows prefers-color-scheme; light/dark fix it (data-theme on the script tag wins)
    var theme = attr('theme') || a.theme;
    theme = theme === 'light' || theme === 'dark' ? theme : 'auto';
    // Replies may link only to this site, its allowed origins and the contact links; other links show as text
    setLinkHosts(config.link_hosts, location.hostname);
    var contact = a.contact || {};
    var wa =safeUrl(contact.whatsapp) ? contact.whatsapp : '';
    // Week-4 features: each stays off when an older server leaves its config group out
    var leads = config.leads || {};
    var leadPlan = leads.enabled ? planFields(leads.fields, LANG) : [];
    var privacy = config.privacy && typeof config.privacy === 'object' ? config.privacy : null;
    var needConsent = !!(privacy && privacy.require_consent);
    var policyUrl = privacy && /^https?:/i.test(safeUrl(privacy.policy_url) || '') ? privacy.policy_url.trim() : '';
    var hours = config.hours || {};
    var leadCard = null;
    var seq = 0;
    var state = load();
    var sending = false;
    var isOpen = inline;
    var closeTimer = 0;

    function local(obj) {
      obj = obj || {};
      return String(obj[LANG] || obj.en || '');
    }
    function localList(obj) {
      obj = obj || {};
      var l = Array.isArray(obj[LANG]) && obj[LANG].length ? obj[LANG] : obj.en;
      return Array.isArray(l) ? l.filter(function (s) { return typeof s === 'string' && s.trim(); }).slice(0, 6) : [];
    }

    // Host element + shadow root; brand colours as custom properties
    var host = el('div', { 'data-yuzu': '' });
    if (inline) host.style.cssText = 'display:block;height:100%';
    (inline ? target : document.body).appendChild(host);
    var shadow = host.attachShadow({ mode: 'open' });
    // Brand "ink" for icons/outlines on the page background: a darker shade when the brand is light
    var brandInk = onBrand === '#ffffff' ? color : 'color-mix(in srgb,' + color + ' 55%,#000)';
    // On dark backgrounds a light brand (yuzu yellow) is itself the most readable ink
    var brandInkDark = onBrand === '#ffffff' ? 'color-mix(in srgb,' + color + ' 60%,#fff)' : color;
    shadow.appendChild(el('style', { text: ':host{--brand:' + color + ';--on-brand:' + onBrand + ';--brand-ink:' + brandInk + ';--brand-ink-dark:' + brandInkDark + '}\n' + CSS }));

    var rootEl = el('div', { cls: 'yz ' + (inline ? 'yz-inline' : 'yz-float') + (position === 'left' ? ' yz-left' : '') + (theme !== 'auto' ? ' yz-' + theme : ''), lang: LANG });
    shadow.appendChild(rootEl);

    var launcher = null;
    if (!inline) {
      launcher = el('button', { type: 'button', cls: 'yz-launcher', 'aria-label': T.open, title: T.open, 'aria-expanded': 'false', 'aria-controls': 'yz-panel' }, logo());
      launcher.addEventListener('click', function () { toggle(); });
      rootEl.appendChild(launcher);
      rootEl.appendChild(el('div', { cls: 'yz-backdrop', 'aria-hidden': 'true', onclick: function () { close(); } }));
    }

    var name = String(a.name || 'Yuzu');
    var panel = el('div', { id: 'yz-panel', cls: 'yz-panel', role: inline ? 'region' : 'dialog', 'aria-label': name, dir: LANG === 'ar' ? 'rtl' : 'ltr', hidden: !inline });
    var menuBtn = iconButton('dots', T.menu, function () { if (menu.hidden) openMenu(0); else closeMenu(true); }, 'yz-dots');
    menuBtn.setAttribute('aria-haspopup', 'menu');
    menuBtn.setAttribute('aria-expanded', 'false');
    menuBtn.setAttribute('aria-controls', 'yz-menu');
    var head = el('div', { cls: 'yz-head' },
      el('div', { cls: 'yz-avatar' }, logo()),
      el('div', { cls: 'yz-title' }, el('b', { text: name, dir: 'auto' }), el('span', { text: T.subtitle })),
      menuBtn,
      inline ? null : iconButton('close', T.close, function () { close(); })
    );
    var menu = el('div', { id: 'yz-menu', cls: 'yz-menu', role: 'menu', 'aria-label': T.menu, hidden: true });
    function menuItem(ic, label, fn, cls) {
      return menu.appendChild(el('button', { type: 'button', role: 'menuitem', tabindex: '-1', cls: 'yz-mi ' + (cls || ''), onclick: function (e) {
        closeMenu(false);
        fn(e);
      } }, icon(ic), label));
    }
    menuItem('reset', T.newChat, function () { reset(true); });
    var cbItem = leadPlan.length ? menuItem('phone', T.callback, function () { showLead(true); }) : null;
    if (wa) menuItem('chat', T.waTalk, handoff);
    menuItem('trash', T.del, askDelete, 'yz-danger');

    var hoursEl = null;
    if (hours.enabled && hours.open_now === false) {
      var when = formatNextOpen(hours.next_open, LANG, hours.timezone);
      var note = String((hours.closed_note || {})[LANG] || '').trim() || (when ? fmt(T.closedAt, { when: when }) : T.closed);
      hoursEl = el('div', { cls: 'yz-hours', role: 'note' }, icon('clock'), el('span', { text: note, dir: 'auto' }));
    }
    var log = el('div', { cls: 'yz-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions', tabindex: '0', 'aria-label': name });
    var typing = el('div', { cls: 'yz-typing', hidden: true, role: 'status', 'aria-label': T.typing }, el('i'), el('i'), el('i'));
    var starters = el('div', { cls: 'yz-starters', role: 'group', 'aria-label': T.suggestions });
    var input = el('textarea', { cls: 'yz-input', rows: '1', maxlength: String(max), placeholder: T.placeholder, 'aria-label': T.placeholder, dir: 'auto' });
    var sendBtn = el('button', { type: 'submit', cls: 'yz-send', 'aria-label': T.send, title: T.send, disabled: true }, icon('send'));
    var count = el('span', { cls: 'yz-count', 'aria-live': 'polite' });
    var form = el('form', { cls: 'yz-form' },
      el('div', { cls: 'yz-row' }, input, sendBtn),
      el('div', { cls: 'yz-meta' }, el('span', { text: T.disclaimer }), count));
    var gateBtn = el('button', { type: 'button', cls: 'yz-btn', onclick: agree }, T.agree);
    var gate = el('div', { cls: 'yz-gate', hidden: true }, el('span', { text: noticeText() || T.notice0, dir: 'auto' }),
      policyUrl ? el('a', { href: policyUrl, target: '_blank', rel: 'noopener noreferrer', text: T.policy }) : null, gateBtn);
    panel.appendChild(head);
    if (hoursEl) panel.appendChild(hoursEl);
    panel.appendChild(menu);
    panel.appendChild(log);
    panel.appendChild(starters);
    panel.appendChild(form);
    panel.appendChild(gate);
    if (a.branding !== false) panel.appendChild(el('div', { cls: 'yz-powered', text: T.powered }));
    rootEl.appendChild(panel);

    localList(a.starters).forEach(function (s) {
      starters.appendChild(el('button', { type: 'button', cls: 'yz-chip', dir: 'auto', text: s, onclick: function () { send(s); } }));
    });

    /* ---- messages ---- */

    function scrollDown() {
      log.scrollTop = log.scrollHeight;
    }

    function contactLinks() {
      var out = [];
      if (contact.whatsapp) out.push({ title: T.whatsapp, url: contact.whatsapp, icon: 'chat' });
      if (contact.url) out.push({ title: T.contact, url: contact.url, icon: 'mail' });
      return out;
    }

    /** A row of link chips: answer links, then (optionally) contact buttons, without duplicate URLs. */
    function chips(links, withContact) {
      var seen = {};
      var row = el('div', { cls: 'yz-chips' });
      (Array.isArray(links) ? links : []).concat(withContact ? contactLinks() : []).forEach(function (l) {
        var href = l && safeUrl(l.url);
        if (!href || seen[href]) return;
        seen[href] = 1;
        var ic = l.icon || (href === contact.whatsapp ? 'chat' : href === contact.url ? 'mail' : 'link');
        row.appendChild(el('a', { cls: 'yz-chip', href: href, target: '_blank', rel: 'noopener noreferrer nofollow', dir: 'auto',
          onclick: wa && href === wa ? handoff : null }, icon(ic), String(l.title || href).slice(0, 80)));
      });
      return row.childNodes.length ? row : null;
    }

    function onCopy(text, btn) {
      var label = btn.getAttribute('data-label') || btn.getAttribute('aria-label');
      btn.setAttribute('data-label', label);
      copyText(text, shadow).then(function () {
        var span = btn.querySelector('span');
        var svg = btn.querySelector('svg');
        var check = icon('check');
        btn.replaceChild(check, svg);
        if (span) span.textContent = T.copied;
        btn.setAttribute('aria-label', T.copied);
        setTimeout(function () {
          btn.replaceChild(svg, check);
          if (span) span.textContent = T.copy;
          btn.setAttribute('aria-label', label);
        }, 1600);
      }, function () { /* clipboard refused */ });
    }

    function addUser(text) {
      log.insertBefore(el('div', { cls: 'yz-msg yz-user' },
        el('span', { cls: 'yz-sr', text: T.you + ': ' }),
        el('div', { cls: 'yz-bubble', dir: 'auto', text: text })), typing);
    }

    function addBot(m, isGreeting) {
      // plain: server notices (lead saved) are shown as text, never parsed
      var bubble = m.plain ? el('div', { cls: 'yz-bubble', dir: 'auto', text: m.text })
        : renderBlocks(parseMarkdown(m.text), el('div', { cls: 'yz-bubble', dir: 'auto' }), onCopy);
      var node = el('div', { cls: 'yz-msg yz-bot' }, el('span', { cls: 'yz-sr', text: T.bot + ': ' }), bubble);
      if (!isGreeting && !m.plain) {
        var row = chips(m.links, m.no_info);
        if (m.offer && leadPlan.length && !state.lead) {
          row = row || el('div', { cls: 'yz-chips' });
          row.insertBefore(el('button', { type: 'button', cls: 'yz-chip yz-primary yz-offer', onclick: function () { showLead(true); } },
            icon('phone'), T.leave), row.firstChild);
        }
        if (row) node.appendChild(row);
        var actions = el('div', { cls: 'yz-actions' });
        var copyBtn = iconButton('copy', T.copy, function () { onCopy(m.text, copyBtn); });
        actions.appendChild(copyBtn);
        if (m.id) {
          var up = iconButton('up', T.helpful, function () { vote('up'); });
          var down = iconButton('up', T.notHelpful, function () { vote('down'); }, 'yz-down');
          var mark = function () {
            up.setAttribute('aria-pressed', String(m.fb === 'up'));
            down.setAttribute('aria-pressed', String(m.fb === 'down'));
          };
          var vote = function (value) {
            if (m.fb === value) return;
            m.fb = value;
            mark();
            save(state);
            api('feedback', { conversation: state.conversation, message_id: m.id, value: value }).catch(function () {});
          };
          mark();
          actions.appendChild(up);
          actions.appendChild(down);
        }
        node.appendChild(actions);
      }
      log.insertBefore(node, typing);
    }

    function addError(message, links, retry) {
      var node = el('div', { cls: 'yz-msg yz-bot yz-error', role: 'alert' }, el('div', { cls: 'yz-bubble', dir: 'auto', text: message }));
      var row = chips(links, true) || el('div', { cls: 'yz-chips' });
      if (retry) {
        row.insertBefore(el('button', { type: 'button', cls: 'yz-chip yz-primary', onclick: function () {
          if (node.parentNode) node.parentNode.removeChild(node);
          retry();
        } }, icon('retry'), T.retry), row.firstChild);
      }
      if (row.childNodes.length) node.appendChild(row);
      log.insertBefore(node, typing);
    }

    function addNote(text, status) {
      log.insertBefore(el('p', { cls: 'yz-note', dir: 'auto', text: text, role: status ? 'status' : null }), typing);
      scrollDown();
    }

    function daysText(d) {
      if (LANG !== 'ar') return d + (d === 1 ? ' day' : ' days');
      var r = d % 100;
      return d === 1 ? 'يوم واحد' : d === 2 ? 'يومين' : d + (r > 2 && r < 11 ? ' أيام' : d > 100 && r < 3 ? ' يوم' : ' يوماً');
    }

    // Owner's notice in this language, else the built-in one (without a number if the server is older)
    function noticeText() {
      if (!privacy) return '';
      var own = String((privacy.notice || {})[LANG] || '').trim();
      var d = parseInt(privacy.chat_days, 10);
      return own || (d > 0 ? fmt(T.notice, { days: daysText(d) }) : T.notice0);
    }

    function gateUp() {
      var up = needConsent && !state.consent;
      gate.hidden = !up;
      form.hidden = up;
      return up;
    }

    function call(path, body) {
      return api(path, body).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (d) { return { status: res.status, data: d || {} }; });
      });
    }

    function failText() {
      return navigator.onLine === false ? T.offline : T.error;
    }

    function agree() {
      gateBtn.disabled = true;
      call('consent', { conversation: state.conversation, lang: LANG }).then(function (r) {
        gateBtn.disabled = false;
        if (!r.data.ok) return addError(String(r.data.message || T.error), [], null);
        state.conversation = typeof r.data.conversation === 'string' ? r.data.conversation : state.conversation;
        state.consent = true;
        save(state);
        renderAll();
        gateUp();
        updateInput();
        input.focus();
      }, function () {
        gateBtn.disabled = false;
        addError(failText(), [], null);
        scrollDown();
      });
    }

    function renderAll() {
      while (log.firstChild) log.removeChild(log.firstChild);
      log.appendChild(typing);
      leadCard = null;
      var notice = gateUp() ? '' : noticeText();
      if (notice) addNote(notice);
      var greeting = local(a.greeting);
      if (greeting) addBot({ text: greeting }, true);
      state.messages.forEach(function (m) {
        if (m && m.role === 'user') addUser(String(m.text || ''));
        else if (m && m.role === 'bot') addBot(m);
      });
      starters.hidden = state.messages.length > 0 || !starters.childNodes.length;
      scrollDown();
    }

    /* ---- input ---- */

    function updateInput() {
      if (!panel.hidden) {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight || 34, 140) + 'px';
      }
      var len = input.value.length;
      var left = max - len;
      count.textContent = len >= max * 0.8 ? left + T.left : '';
      count.className = 'yz-count' + (left <= 0 ? ' yz-over' : '');
      sendBtn.disabled = sending || !input.value.trim() || len > max;
    }

    function setSending(on) {
      sending = on;
      input.disabled = on;
      typing.hidden = !on;
      updateInput();
      scrollDown();
    }

    function submit() {
      if (sending || !input.value.trim()) return;
      var text = input.value;
      input.value = '';
      send(text);
    }

    input.addEventListener('input', updateInput);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      submit();
    });

    /* ---- chat ---- */

    function send(text) {
      text = String(text == null ? '' : text).trim().slice(0, max);
      if (!text || sending) return;
      if (!isOpen) open();
      if (gateUp()) {
        input.value = text;
        return gateBtn.focus();
      }
      starters.hidden = true;
      addUser(text);
      state.messages.push({ role: 'user', text: text });
      save(state);
      request(text);
    }

    function request(text) {
      setSending(true);
      var status = 0;
      var body = { message: text, page: location.pathname.slice(0, 250), lang: LANG };
      if (state.conversation) body.conversation = state.conversation;
      api('chat', body).then(function (res) {
        status = res.status;
        return res.json().catch(function () { return {}; });
      }).then(function (data) {
        var auto = false;
        setSending(false);
        if (data && data.ok) {
          state.conversation = data.conversation || state.conversation;
          var m = { role: 'bot', text: String(data.reply || ''), id: data.message_id, links: Array.isArray(data.links) ? data.links : [], no_info: !!data.no_info, offer: !!data.offer_lead };
          state.messages.push(m);
          // Auto-open the form once per conversation when the visitor asked to be contacted ([[lead]]),
          // not when the offer only comes from a missing answer: there the chip is enough.
          auto = m.offer && !m.no_info && !state.auto && !state.lead && leadPlan.length;
          if (auto) state.auto = true;
          save(state);
          addBot(m);
          emit('yuzu:message', data);
        } else if (data && data.error === 'consent_required') {
          state.consent = false;
          state.messages.pop(); // not stored by the server; offer it again after "Agree"
          save(state);
          renderAll();
          input.value = text;
          gateBtn.focus();
          return;
        } else {
          if (data && typeof data.conversation === 'string') {
            state.conversation = data.conversation;
            save(state);
          }
          // Retry only helps when the server or network failed (5xx), not for 4xx
          var canRetry = status >= 500;
          addError((data && data.message) || T.error, data && data.links, canRetry ? function () { request(text); } : null);
        }
        scrollDown();
        if (auto) showLead(false);
        if (isOpen) input.focus();
      }, function () {
        setSending(false);
        addError(failText(), [], function () { request(text); });
        scrollDown();
      });
    }

    function reset(focus) {
      state = { conversation: null, messages: [] };
      forget();
      renderAll();
      if (focus) (gate.hidden ? input : gateBtn).focus();
    }

    /* ---- menu ---- */

    function menuItems() {
      return [].filter.call(menu.querySelectorAll('[role="menuitem"]'), function (n) { return !n.hidden; });
    }

    function openMenu(at) {
      if (cbItem) cbItem.hidden = !!state.lead;
      menu.hidden = false;
      menuBtn.setAttribute('aria-expanded', 'true');
      var it = menuItems();
      it[at < 0 ? it.length - 1 : 0].focus();
    }

    function closeMenu(focusBtn) {
      if (menu.hidden) return;
      menu.hidden = true;
      menuBtn.setAttribute('aria-expanded', 'false');
      if (focusBtn) menuBtn.focus();
    }

    menuBtn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openMenu(e.key === 'ArrowUp' ? -1 : 0);
      }
    });
    menu.addEventListener('keydown', function (e) {
      var it = menuItems();
      var i = it.indexOf(shadow.activeElement);
      var k = e.key;
      if (k === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      } else if (k === 'Tab') closeMenu(false);
      else if (/^(ArrowDown|ArrowUp|Home|End)$/.test(k)) {
        e.preventDefault();
        i = k === 'Home' ? 0 : k === 'End' ? it.length - 1 : (i + (k === 'ArrowDown' ? 1 : -1) + it.length) % it.length;
        it[i].focus();
      }
    });
    document.addEventListener('pointerdown', function (e) {
      var path = e.composedPath ? e.composedPath() : [];
      if (!menu.hidden && path.indexOf(menu) < 0 && path.indexOf(menuBtn) < 0) closeMenu(false);
    });

    /* ---- WhatsApp hand-off ---- */

    // The tab is opened synchronously in the click (popup blockers allow that), then pointed at the
    // URL with the summary and ref once /handoff answers. window.open with "noopener" would return
    // null, so the opener link is cut by hand instead.
    function handoff(e) {
      var w = null;
      try {
        w = window.open('', '_blank');
      } catch (x) { /* blocked */ }
      if (!w) { // a link keeps its own navigation to contact.whatsapp; a menu item tries the plain link
        if (!e || !e.currentTarget || e.currentTarget.tagName !== 'A') window.open(wa, '_blank', 'noopener');
        return;
      }
      if (e) e.preventDefault();
      try {
        w.opener = null;
      } catch (x) { /* ignore */ }
      var done = false;
      var go = function (url) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          w.location.replace(url);
        } catch (x) { /* window closed */ }
      };
      var timer = setTimeout(function () { go(wa); }, 8000);
      call('handoff', { conversation: state.conversation, lang: LANG }).then(function (r) {
        var d = r.data;
        go(d.ok && safeUrl(d.url) ? d.url : wa);
        if (d.ok && typeof d.ref === 'string' && d.ref) {
          addNote(fmt(T.ref, { ref: d.ref.slice(0, 20) }), true);
          emit('yuzu:handoff', { ref: d.ref });
        }
      }, function () { go(wa); });
    }

    /* ---- delete my chat ---- */

    function askDelete() {
      if (!isOpen) open();
      var yes = el('button', { type: 'button', cls: 'yz-btn yz-red' }, icon('trash'), T.delYes);
      var no = el('button', { type: 'button', cls: 'yz-btn yz-ghost' }, T.cancel);
      var err = el('div', { cls: 'yz-ferr', role: 'alert' });
      var box = el('div', { cls: 'yz-card', role: 'group', 'aria-label': T.del }, el('p', { text: T.delAsk }), el('div', { cls: 'yz-btns' }, yes, no), err);
      no.addEventListener('click', function () {
        log.removeChild(box);
        input.focus();
      });
      yes.addEventListener('click', function () {
        yes.disabled = true;
        (state.conversation ? call('forget', { conversation: state.conversation }) : Promise.resolve({ status: 204 })).then(function (r) {
          if (r.status >= 400) throw new Error('forget');
          reset(false);
          addNote(T.deleted, true);
          (gate.hidden ? input : gateBtn).focus();
        }).catch(function () {
          yes.disabled = false;
          err.textContent = failText();
        });
      });
      log.insertBefore(box, typing);
      scrollDown();
      no.focus();
    }

    /* ---- lead form ---- */

    function uid() {
      return 'yz-f' + (++seq);
    }

    function showLead(focus) {
      if (!leadPlan.length || state.lead) return;
      if (!isOpen) open();
      if (!leadCard) {
        leadCard = buildLead();
        log.insertBefore(leadCard, typing);
      }
      if (focus) leadCard.querySelector('.yz-in,input').focus();
      else log.scrollTop += leadCard.getBoundingClientRect().top - log.getBoundingClientRect().top - 96; // keep the reply in sight
    }

    function buildLead() {
      var ctls = [];
      var card = el('form', { cls: 'yz-card', novalidate: true, 'aria-label': T.leave }, el('p', { text: T.leadTitle, dir: 'auto' }));
      leadPlan.forEach(function (p) {
        var fid = uid();
        var err = el('div', { cls: 'yz-ferr', id: fid + 'e' });
        var star = p.required ? el('span', { cls: 'yz-req', 'aria-hidden': 'true', text: '*' }) : null;
        var c = { p: p, err: err, inputs: [] };
        var box;
        if (p.control === 'segmented') {
          var group = el('div', { cls: 'yz-seg' });
          p.options.forEach(function (o) {
            var r = el('input', { type: 'radio', name: fid, value: o.value, cls: 'yz-offscreen', 'aria-describedby': fid + 'e' });
            c.inputs.push(r);
            group.appendChild(el('label', { cls: 'yz-opt' }, r, el('span', { text: o.label, dir: 'auto' })));
          });
          box = el('fieldset', { role: 'radiogroup', 'aria-required': p.required ? 'true' : null },
            el('legend', { cls: 'yz-lbl' }, el('span', { text: p.label, dir: 'auto' }), star), group, err);
          c.get = function () {
            var on = group.querySelector('input:checked');
            return on ? on.value : '';
          };
        } else {
          var inp;
          if (p.control === 'select') {
            inp = el('select', { cls: 'yz-in', id: fid, dir: 'auto' }, el('option', { value: '', text: T.choose }));
            p.options.forEach(function (o) { inp.appendChild(el('option', { value: o.value, text: o.label })); });
          } else {
            var at = { cls: 'yz-in', id: fid, maxlength: String(p.max), dir: 'auto', autocomplete: p.id === 'name' ? 'name' : null };
            if (p.type === 'phone') {
              at = { cls: 'yz-in', id: fid, type: 'tel', inputmode: 'tel', autocomplete: 'tel', dir: 'ltr', maxlength: String(p.max), placeholder: '050 123 4567' };
            } else if (p.type === 'email') {
              at.type = 'email';
              at.autocomplete = 'email';
              at.dir = 'ltr';
            }
            if (p.control === 'textarea') at.rows = '3';
            inp = el(p.control === 'textarea' ? 'textarea' : 'input', at);
          }
          inp.setAttribute('aria-describedby', fid + 'e');
          if (p.required) inp.setAttribute('aria-required', 'true');
          inp.addEventListener('blur', function () {
            if (p.type === 'phone') {
              var e164 = normalizePhone(inp.value);
              if (e164) inp.value = formatPhone(e164);
            }
            if (inp.value.trim()) check(c); // don't flag empty fields until submit
          });
          c.inputs.push(inp);
          c.get = function () { return inp.value; };
          box = el('div', null, el('label', { cls: 'yz-lbl', for: fid }, el('span', { text: p.label, dir: 'auto' }), star), inp, err);
        }
        ctls.push(c);
        card.appendChild(box);
      });

      var cid = uid();
      var cb = el('input', { type: 'checkbox', id: cid, 'aria-required': 'true', 'aria-describedby': cid + 'e' });
      var cErr = el('div', { cls: 'yz-ferr', id: cid + 'e' });
      var site = String(a.site_name || location.hostname.replace(/^www\./, ''));
      var parts = fmt(T.leadConsent, { site: site }).split(/\[|\]/);
      var label = el('label', { for: cid }, parts[0],
        policyUrl ? el('a', { href: policyUrl, target: '_blank', rel: 'noopener noreferrer', text: parts[1] }) : parts[1], parts[2] || '');
      card.appendChild(el('div', null, el('div', { cls: 'yz-check' }, cb, label), cErr));
      cb.addEventListener('change', function () { if (cb.checked) cErr.textContent = ''; });

      // Honeypot: invisible to people and screen readers, filled in by naive bots
      var hp = el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
      card.appendChild(el('div', { cls: 'yz-hp', 'aria-hidden': 'true' }, hp));

      var formErr = el('div', { cls: 'yz-ferr', role: 'alert' });
      var submitBtn = el('button', { type: 'submit', cls: 'yz-btn' }, T.leadSend);
      card.appendChild(formErr);
      card.appendChild(el('div', { cls: 'yz-btns' }, submitBtn, el('button', { type: 'button', cls: 'yz-btn yz-ghost', onclick: function () {
        log.removeChild(card);
        leadCard = null;
        input.focus();
      } }, T.notNow)));

      function setErr(c, msg) {
        c.err.textContent = msg ? String(msg).slice(0, 300) : '';
        c.inputs.forEach(function (n) { n.setAttribute('aria-invalid', msg ? 'true' : 'false'); });
      }
      function check(c) {
        var k = checkField(c.p, c.get());
        setErr(c, !k ? '' : k === 'required' ? (c.p.options ? T.e_choice : T.e_required) : k === 'long' ? fmt(T.e_long, { n: c.p.max }) : T['e_' + k]);
        return !k;
      }
      // Bring the focused field above the on-screen keyboard
      card.addEventListener('focusin', function (e) {
        var t = e.target; // cleared once dispatch ends (shadow DOM retargeting)
        setTimeout(function () { if (t.isConnected) t.scrollIntoView({ block: 'nearest' }); }, 300);
      });
      card.addEventListener('submit', function (e) {
        e.preventDefault();
        if (submitBtn.disabled) return;
        var first = null;
        var fields = {};
        ctls.forEach(function (c) {
          if (!check(c) && !first) first = c.inputs[0];
          fields[c.p.id] = c.get().trim();
        });
        cErr.textContent = cb.checked ? '' : T.e_consent;
        if (!cb.checked) first = first || cb;
        formErr.textContent = '';
        if (first) return first.focus();
        submitBtn.disabled = true;
        submitBtn.textContent = T.sendingL;
        call('lead', { conversation: state.conversation, lang: LANG, page: location.pathname.slice(0, 250), fields: fields, consent: true, website: hp.value })
          .then(function (r) {
            var d = r.data;
            submitBtn.disabled = false;
            submitBtn.textContent = T.leadSend;
            if (d.ok) return leadSaved(card, d);
            var bad = d.fields && typeof d.fields === 'object' ? d.fields : {};
            ctls.forEach(function (c) {
              if (typeof bad[c.p.id] === 'string') {
                setErr(c, bad[c.p.id]);
                first = first || c.inputs[0];
              }
            });
            if (d.error === 'consent_required' || typeof bad.consent === 'string') {
              cErr.textContent = String(bad.consent || d.message || T.e_consent).slice(0, 300);
              first = first || cb;
            }
            if (first) first.focus();
            else formErr.textContent = String(d.message || T.error).slice(0, 300);
          }, function () {
            submitBtn.disabled = false;
            submitBtn.textContent = T.leadSend;
            formErr.textContent = failText();
          });
      });
      return card;
    }

    function leadSaved(card, d) {
      state.lead = true;
      while (card.firstChild) card.removeChild(card.firstChild);
      card.appendChild(el('div', { cls: 'yz-done' }, icon('check'), T.leadSent));
      leadCard = null;
      [].slice.call(log.querySelectorAll('.yz-offer')).forEach(function (n) { n.parentNode.removeChild(n); });
      var m = { role: 'bot', text: String(d.message || T.leadSent).slice(0, 1000), plain: true };
      state.messages.push(m);
      save(state);
      addBot(m);
      scrollDown();
      emit('yuzu:lead', { lead_id: d.lead_id });
      input.focus();
    }

    // Phones: keep the full-screen sheet inside the visible area while the keyboard is open
    var vv = window.visualViewport;
    if (vv && !inline) {
      var fit = function () {
        var small = window.matchMedia('(max-width:639px)').matches;
        panel.style.height = small ? vv.height + 'px' : '';
        panel.style.top = small ? vv.offsetTop + 'px' : '';
        var f = shadow.activeElement;
        if (f && f !== input && log.contains(f)) f.scrollIntoView({ block: 'nearest' });
      };
      vv.addEventListener('resize', fit);
      vv.addEventListener('scroll', fit);
    }

    /* ---- open / close ---- */

    var pageOverflow = null;
    function open() {
      if (inline) return input.focus();
      if (isOpen) return;
      clearTimeout(closeTimer);
      isOpen = true;
      panel.hidden = false;
      rootEl.classList.add('yz-is-open');
      // Phones: the page behind the full-screen chat doesn't scroll
      if (window.matchMedia('(max-width:639px)').matches) {
        pageOverflow = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
      }
      setLauncher(true);
      updateInput();
      requestAnimationFrame(function () {
        panel.classList.add('yz-shown');
        scrollDown();
      });
      input.focus();
      emit('yuzu:open');
    }

    function close() {
      if (inline || !isOpen) return;
      isOpen = false;
      panel.classList.remove('yz-shown');
      rootEl.classList.remove('yz-is-open');
      if (pageOverflow !== null) { document.documentElement.style.overflow = pageOverflow; pageOverflow = null; }
      setLauncher(false);
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      closeTimer = setTimeout(function () { panel.hidden = true; }, reduce ? 0 : 180);
      launcher.focus();
      emit('yuzu:close');
    }

    // Launcher shows a chat icon when closed and an X when open
    function setLauncher(on) {
      launcher.setAttribute('aria-expanded', String(on));
      launcher.setAttribute('aria-label', on ? T.close : T.open);
      launcher.title = on ? T.close : T.open;
      launcher.replaceChild(on ? icon('close') : logo(), launcher.firstChild);
    }

    function toggle() {
      if (isOpen) close();
      else open();
    }

    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !menu.hidden) return closeMenu(true);
      if (e.key === 'Escape' && !inline) {
        e.stopPropagation();
        close();
      }
    });

    renderAll();
    updateInput();

    return { open: open, close: close, toggle: toggle, send: send, reset: function () { reset(false); } };
  }

  function start() {
    api('config').then(function (res) {
      return res.ok ? res.json() : null;
    }).then(function (config) {
      if (!config || !config.ok || !config.ready) return; // render nothing
      widget = Widget(config);
      emit('yuzu:ready', { version: config.version, lang: LANG });
      if (pending.open) widget.open();
      pending.send.forEach(function (t) { widget.send(t); });
      pending.send = [];
    }).catch(function () { /* API unreachable: render nothing */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
