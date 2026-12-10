// @ts-check
/**
 * The HTML and XML parser facade (spec/v0.3.md 10.1): the only module that imports htmlparser2.
 *
 * The PHP Extractor reads pages with libxml2's HTML parser (DOMDocument::loadHTML). htmlparser2's
 * Parser closes elements by HTML5-style rules that differ from libxml2's, so this module drives
 * htmlparser2's Tokenizer directly and builds the tree with libxml2's rules, measured on libxml2
 * 2.9-2.11 through PHP (spec/v0.3-notes/N3.md has the probes):
 * - implied html, head and body (htmlCheckImplied) and an implied p for text directly in html or
 *   head (htmlCheckParagraph); misplaced html, head and body tags are dropped;
 * - libxml2's start-tag auto-close table (a new <p> closes an open <b>; <section> does not close
 *   <p>; <dt> does not close <dt>) and end-tag priorities (</span> can't close an open <div>);
 * - "<x/>" closes any element; whitespace text is kept (DOMDocument keeps blanks);
 * - only HTML 4 entities, with libxml2's rules (named ones need ";", numeric ones don't);
 * - script and style are raw text (CDATA nodes) in which other end tags are dropped;
 * - PHP feeds libxml2 a copy with every non-ASCII character as "&#N;". Where libxml2 does not decode
 *   references (comments, processing instructions, script and style), the text here is encoded
 *   the same way, so JSON-LD, comment text and textContent equal PHP's.
 *
 * Sitemaps: parseXml() reads XML with the tokenizer in xmlMode (no DTD, no entity expansion: the
 * crawler refuses DOCTYPE/ENTITY first) and refuses documents that are not well-formed, as PHP's
 * loadXML() does.
 */

import { Tokenizer } from 'htmlparser2';

/**
 * @typedef {object} HNode
 * @property {'document'|'element'|'text'|'cdata'|'comment'|'pi'} type
 * @property {string} name          element name (lower case in HTML), '' otherwise
 * @property {Map<string, string>} attrs
 * @property {HNode[]} children
 * @property {HNode|null} parent
 * @property {string} data          text, CDATA, comment or PI content
 */

/** HTML 4.01 named entities (libxml2's html40EntitiesTable: 252 + apos). */
const ENTITY_TABLE =
  'quot:34 amp:38 lt:60 gt:62 nbsp:160 iexcl:161 cent:162 pound:163 curren:164 yen:165 brvbar:166 sect:167 ' +
  'uml:168 copy:169 ordf:170 laquo:171 not:172 shy:173 reg:174 macr:175 deg:176 plusmn:177 sup2:178 sup3:179 ' +
  'acute:180 micro:181 para:182 middot:183 cedil:184 sup1:185 ordm:186 raquo:187 frac14:188 frac12:189 ' +
  'frac34:190 iquest:191 Agrave:192 Aacute:193 Acirc:194 Atilde:195 Auml:196 Aring:197 AElig:198 Ccedil:199 ' +
  'Egrave:200 Eacute:201 Ecirc:202 Euml:203 Igrave:204 Iacute:205 Icirc:206 Iuml:207 ETH:208 Ntilde:209 ' +
  'Ograve:210 Oacute:211 Ocirc:212 Otilde:213 Ouml:214 times:215 Oslash:216 Ugrave:217 Uacute:218 Ucirc:219 ' +
  'Uuml:220 Yacute:221 THORN:222 szlig:223 agrave:224 aacute:225 acirc:226 atilde:227 auml:228 aring:229 ' +
  'aelig:230 ccedil:231 egrave:232 eacute:233 ecirc:234 euml:235 igrave:236 iacute:237 icirc:238 iuml:239 ' +
  'eth:240 ntilde:241 ograve:242 oacute:243 ocirc:244 otilde:245 ouml:246 divide:247 oslash:248 ugrave:249 ' +
  'uacute:250 ucirc:251 uuml:252 yacute:253 thorn:254 yuml:255 OElig:338 oelig:339 Scaron:352 scaron:353 ' +
  'Yuml:376 fnof:402 circ:710 tilde:732 Alpha:913 Beta:914 Gamma:915 Delta:916 Epsilon:917 Zeta:918 Eta:919 ' +
  'Theta:920 Iota:921 Kappa:922 Lambda:923 Mu:924 Nu:925 Xi:926 Omicron:927 Pi:928 Rho:929 Sigma:931 Tau:932 ' +
  'Upsilon:933 Phi:934 Chi:935 Psi:936 Omega:937 alpha:945 beta:946 gamma:947 delta:948 epsilon:949 zeta:950 ' +
  'eta:951 theta:952 iota:953 kappa:954 lambda:955 mu:956 nu:957 xi:958 omicron:959 pi:960 rho:961 sigmaf:962 ' +
  'sigma:963 tau:964 upsilon:965 phi:966 chi:967 psi:968 omega:969 thetasym:977 upsih:978 piv:982 ensp:8194 ' +
  'emsp:8195 thinsp:8201 zwnj:8204 zwj:8205 lrm:8206 rlm:8207 ndash:8211 mdash:8212 lsquo:8216 rsquo:8217 ' +
  'sbquo:8218 ldquo:8220 rdquo:8221 bdquo:8222 dagger:8224 Dagger:8225 bull:8226 hellip:8230 permil:8240 ' +
  'prime:8242 Prime:8243 lsaquo:8249 rsaquo:8250 oline:8254 frasl:8260 euro:8364 image:8465 weierp:8472 ' +
  'real:8476 trade:8482 alefsym:8501 larr:8592 uarr:8593 rarr:8594 darr:8595 harr:8596 crarr:8629 lArr:8656 ' +
  'uArr:8657 rArr:8658 dArr:8659 hArr:8660 forall:8704 part:8706 exist:8707 empty:8709 nabla:8711 isin:8712 ' +
  'notin:8713 ni:8715 prod:8719 sum:8721 minus:8722 lowast:8727 radic:8730 prop:8733 infin:8734 ang:8736 ' +
  'and:8743 or:8744 cap:8745 cup:8746 int:8747 there4:8756 sim:8764 cong:8773 asymp:8776 ne:8800 equiv:8801 ' +
  'le:8804 ge:8805 sub:8834 sup:8835 nsub:8836 sube:8838 supe:8839 oplus:8853 otimes:8855 perp:8869 sdot:8901 ' +
  'lceil:8968 rceil:8969 lfloor:8970 rfloor:8971 lang:9001 rang:9002 loz:9674 spades:9824 clubs:9827 hearts:9829 ' +
  'diams:9830 apos:39'
;

/** @type {Map<string, number>} */
const ENTITIES = new Map(ENTITY_TABLE.split(' ').map((e) => {
  const [k, v] = e.split(':');
  return [k, Number(v)];
}));

/**
 * libxml2's htmlStartClose table, as measured: new tag → open tags it closes when they are the
 * current element.
 * @type {Map<string, Set<string>>}
 */
const START_CLOSE = (() => {
  /** @type {Record<string, string>} old: closed by */
  const byOld = {
    a: 'a fieldset table td th',
    address: 'dd dl dt form li ul',
    b: 'center p td th',
    big: 'p',
    caption: 'col colgroup tbody tfoot thead tr',
    colgroup: 'colgroup tbody tfoot thead tr',
    dd: 'dt',
    dir: 'dd dl dt form ul',
    dl: 'form li',
    dt: 'dd dl',
    font: 'center td th',
    form: 'form',
    h1: 'fieldset form li p table', h2: 'fieldset form li p table', h3: 'fieldset form li p table',
    h4: 'fieldset form li p table', h5: 'fieldset form li p table', h6: 'fieldset form li p table',
    i: 'center p td th',
    legend: 'fieldset',
    li: 'li',
    listing: 'dd dl dt fieldset form li table ul',
    menu: 'dd dl dt form ul',
    ol: 'form ul',
    option: 'optgroup option',
    p: 'address blockquote caption center col colgroup dd dir div dl dt fieldset form frameset h1 h2 h3 h4 h5 h6 hr li listing menu ol p pre table tbody td tfoot th tr ul title xmp',
    pre: 'dd dl dt fieldset form li table ul',
    s: 'p', small: 'p', strike: 'p', tt: 'p',
    span: 'td th',
    tbody: 'tbody tfoot',
    td: 'tbody td tfoot th tr',
    tfoot: 'tbody',
    th: 'tbody td tfoot th tr',
    thead: 'tbody tfoot',
    tr: 'tbody tfoot tr',
    u: 'p td th',
    ul: 'address form menu ol pre',
    head: 'a abbr acronym address b bdo big blockquote center cite code dd dfn dir div dl dt em fieldset font form frameset h1 h2 h3 h4 h5 h6 hr i iframe img kbd li listing map menu ol p pre q s samp small span strike strong sub sup table tt u ul var br xmp body',
  };
  /** @type {Map<string, Set<string>>} */
  const m = new Map();
  for (const [old, list] of Object.entries(byOld)) {
    for (const nw of list.split(' ')) {
      if (!m.has(nw)) {
        m.set(nw, new Set());
      }
      /** @type {Set<string>} */ (m.get(nw)).add(old);
    }
  }
  return m;
})();

/** libxml2's htmlEndPriority (default 100). */
const END_PRIORITY = new Map([['div', 150], ['td', 160], ['th', 160], ['tr', 170], ['thead', 180], ['tbody', 180], ['tfoot', 180], ['table', 190], ['head', 200], ['body', 200], ['html', 220]]);
const VOID = new Set(['area', 'base', 'basefont', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'isindex', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);
const HEAD_TAGS = new Set(['script', 'style', 'meta', 'link', 'title', 'base']);

/**
 * @param {HNode['type']} type
 * @param {string} [name]
 * @param {string} [data]
 * @returns {HNode}
 */
function node(type, name = '', data = '') {
  return { type, name, attrs: new Map(), children: [], parent: null, data };
}

/**
 * mb_encode_numericentity($s, [0x80, 0x10FFFF, 0, 0x1FFFFF]): every non-ASCII character as "&#N;".
 * @param {string} s
 * @returns {string}
 */
export function numericEntities(s) {
  return s.replace(/[^\x00-\x7f]/gu, (c) => '&#' + /** @type {number} */ (c.codePointAt(0)) + ';');
}

/**
 * XML 1.0 Char (libxml2 drops references to anything else).
 * @param {number} c
 * @returns {boolean}
 */
const isXmlChar = (c) => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);

/**
 * Character and entity references in HTML text or attribute values, decoded as libxml2 does
 * (htmlParseReference / htmlParseCharRef / htmlParseEntityRef).
 * @param {string} s
 * @returns {string}
 */
export function decodeHtml(s) {
  if (!s.includes('&')) {
    return s;
  }
  let out = '';
  let i = 0;
  const n = s.length;
  while (i < n) {
    const amp = s.indexOf('&', i);
    if (amp === -1) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, amp);
    i = amp + 1;
    if (s[i] === '#') {
      // character reference; a missing ";" ends it at the first non-digit
      const hex = s[i + 1] === 'x' || s[i + 1] === 'X';
      i += hex ? 2 : 1;
      let val = 0;
      while (i < n && s[i] !== ';') {
        const c = s[i];
        const d = c >= '0' && c <= '9' ? c.charCodeAt(0) - 48
          : hex && c >= 'a' && c <= 'f' ? c.charCodeAt(0) - 87
            : hex && c >= 'A' && c <= 'F' ? c.charCodeAt(0) - 55 : -1;
        if (d < 0) {
          break;
        }
        if (val < 0x110000) {
          val = val * (hex ? 16 : 10) + d;
        }
        i++;
      }
      if (s[i] === ';') {
        i++;
      }
      if (val !== 0 && isXmlChar(val)) {
        out += String.fromCodePoint(val);
      }
      continue;
    }
    const m = /^[A-Za-z_:][A-Za-z0-9_:.\-]*/.exec(s.slice(i, i + 64));
    if (m === null) {
      out += '&';
      continue;
    }
    const name = m[0];
    const cp = s[i + name.length] === ';' ? ENTITIES.get(name) : undefined;
    if (cp === undefined) {
      out += '&' + name;
      i += name.length;
    } else {
      out += String.fromCodePoint(cp);
      i += name.length + 1;
    }
  }
  return out;
}

/** Blank characters of libxml2 (IS_BLANK_CH). */
const NOT_BLANK = /[^ \t\n\r]/;

/**
 * Parses an HTML page into a libxml2-shaped tree.
 * @param {string} html
 * @returns {HNode} the document
 */
export function parseHtml(html) {
  const doc = node('document');
  /** @type {HNode[]} */
  const stack = [];
  let level = 0; // ctxt->html: 3 once a head was opened, 10 once a body was
  let depth = 0; // dropped html/head/body tags whose end tags must be ignored
  /** @type {{ name: string, attrs: Map<string, string> }|null} */
  let tag = null;
  let attrName = '';
  let attrValue = '';
  const slice = (/** @type {number} */ a, /** @type {number} */ b) => html.slice(a, b);
  const current = () => (stack.length > 0 ? stack[stack.length - 1] : null);

  /** @param {HNode} child */
  const append = (child) => {
    const parent = current() ?? doc;
    child.parent = parent;
    parent.children.push(child);
  };
  /** @param {string} name */
  const push = (name) => {
    const el = node('element', name);
    append(el);
    stack.push(el);
    if (level < 3 && name === 'head') {
      level = 3;
    }
    if (level < 10 && name === 'body') {
      level = 10;
    }
    return el;
  };
  /** @param {string} name */
  const autoClose = (name) => {
    const closes = START_CLOSE.get(name);
    while (closes !== undefined && stack.length > 0 && closes.has(/** @type {HNode} */ (current()).name)) {
      stack.pop();
    }
  };
  /** @param {string} name */
  const checkImplied = (name) => {
    if (name === 'html') {
      return;
    }
    if (stack.length === 0) {
      push('html');
    }
    if (name === 'body' || name === 'head') {
      return;
    }
    if (stack.length <= 1 && HEAD_TAGS.has(name)) {
      if (level >= 3) {
        return;
      }
      push('head');
    } else if (name !== 'noframes' && name !== 'frame' && name !== 'frameset') {
      if (level >= 10) {
        return;
      }
      if (stack.some((e) => e.name === 'body' || e.name === 'head')) {
        return;
      }
      push('body');
    }
  };
  /**
   * @param {string} name
   * @param {Map<string, string>} attrs
   * @param {boolean} selfClosing
   */
  const startTag = (name, attrs, selfClosing) => {
    autoClose(name);
    checkImplied(name);
    if ((name === 'html' && stack.length > 0) || (name === 'head' && stack.length !== 1) || (name === 'body' && stack.some((e) => e.name === 'body'))) {
      depth++;
      return;
    }
    if (VOID.has(name)) {
      const el = node('element', name);
      el.attrs = attrs;
      append(el);
      return;
    }
    const el = push(name);
    el.attrs = attrs;
    if (selfClosing) {
      stack.pop();
    }
  };
  /** @param {string} name */
  const endTag = (name) => {
    if (depth > 0 && (name === 'html' || name === 'body' || name === 'head')) {
      depth--;
      return;
    }
    const priority = END_PRIORITY.get(name) ?? 100;
    let i = stack.length - 1;
    for (; i >= 0; i--) {
      if (stack[i].name === name) {
        break;
      }
      if ((END_PRIORITY.get(stack[i].name) ?? 100) > priority) {
        return;
      }
    }
    if (i >= 0) {
      stack.length = i;
    }
  };
  /** @param {string} text decoded */
  const addText = (text) => {
    if (text === '') {
      return;
    }
    const cur = current();
    if (NOT_BLANK.test(text) && (cur === null || cur.name === 'html' || cur.name === 'head')) {
      autoClose('p');
      checkImplied('p');
      push('p');
    }
    const parent = current();
    if (parent === null) {
      return;
    }
    const last = parent.children[parent.children.length - 1];
    if (last !== undefined && last.type === 'text') {
      last.data += text;
    } else {
      append(node('text', '', text));
    }
  };

  const cbs = {
    /** @param {number} a @param {number} b */
    ontext(a, b) {
      const raw = slice(a, b);
      const cur = current();
      if (cur !== null && RAW.has(cur.name)) {
        // libxml2 ends raw text at any "</" + letter and drops that end tag
        const data = numericEntities(raw.replace(/<\/[A-Za-z][^>]*>?/g, ''));
        const last = cur.children[cur.children.length - 1];
        if (last !== undefined && last.type === 'cdata') {
          last.data += data;
        } else if (data !== '') {
          append(node('cdata', '', data));
        }
        return;
      }
      addText(decodeHtml(raw).replace(/[￾￿]/g, ''));
    },
    ontextentity() {},
    /** @param {number} a @param {number} b */
    onopentagname(a, b) {
      tag = { name: slice(a, b).toLowerCase(), attrs: new Map() };
    },
    /** @param {number} a @param {number} b */
    onattribname(a, b) {
      attrName = slice(a, b).toLowerCase();
      attrValue = '';
    },
    /** @param {number} a @param {number} b */
    onattribdata(a, b) {
      attrValue += slice(a, b);
    },
    onattribentity() {},
    onattribend() {
      if (tag !== null && !tag.attrs.has(attrName)) {
        tag.attrs.set(attrName, decodeHtml(attrValue));
      }
      attrValue = '';
    },
    onopentagend() {
      if (tag !== null) {
        startTag(tag.name, tag.attrs, false);
      }
      tag = null;
    },
    onselfclosingtag() {
      if (tag !== null) {
        startTag(tag.name, tag.attrs, true);
      }
      tag = null;
    },
    /** @param {number} a @param {number} b */
    onclosetag(a, b) {
      endTag(slice(a, b).toLowerCase());
    },
    /** @param {number} a @param {number} b @param {number} offset */
    oncomment(a, b, offset) {
      append(node('comment', '', numericEntities(slice(a, b - offset))));
    },
    /** @param {number} a @param {number} b @param {number} offset */
    oncdata(a, b, offset) {
      append(node('comment', '', numericEntities('[CDATA[' + slice(a, b - offset) + ']]')));
    },
    ondeclaration() {},
    /** @param {number} a @param {number} b */
    onprocessinginstruction(a, b) {
      const content = slice(a, b).replace(/^[^ \t\n\r]*[ \t\n\r]*/, '');
      append(node('pi', '', numericEntities(content)));
    },
    onend() {},
  };
  const tokenizer = new Tokenizer({ xmlMode: false, decodeEntities: false }, cbs);
  tokenizer.write(html);
  tokenizer.end();
  return doc;
}

/**
 * The document element (first element child of the document), or null.
 * @param {HNode} doc
 * @returns {HNode|null}
 */
export function documentElement(doc) {
  return doc.children.find((c) => c.type === 'element') ?? null;
}

/**
 * Descendant elements in document order (getElementsByTagName('*'), XPath "//*").
 * @param {HNode} root
 * @returns {HNode[]}
 */
export function elements(root) {
  /** @type {HNode[]} */
  const out = [];
  /** @param {HNode} n */
  const walk = (n) => {
    for (const c of n.children) {
      if (c.type === 'element') {
        out.push(c);
        walk(c);
      }
    }
  };
  walk(root);
  return out;
}

/**
 * Descendant elements with a tag name, in document order ("//tag").
 * @param {HNode} root
 * @param {string} name
 * @returns {HNode[]}
 */
export function find(root, name) {
  return elements(root).filter((e) => e.name === name);
}

/**
 * DOM textContent: for a document or element the text and CDATA of every descendant (no comments
 * or processing instructions); for any other node its own content.
 * @param {HNode} n
 * @returns {string}
 */
export function textContent(n) {
  if (n.type !== 'element' && n.type !== 'document') {
    return n.data;
  }
  let out = '';
  /** @param {HNode} x */
  const walk = (x) => {
    for (const c of x.children) {
      if (c.type === 'text' || c.type === 'cdata') {
        out += c.data;
      } else if (c.type === 'element') {
        walk(c);
      }
    }
  };
  walk(n);
  return out;
}

/**
 * getAttribute(): the value, '' when absent.
 * @param {HNode} el
 * @param {string} name
 * @returns {string}
 */
export function attr(el, name) {
  return el.attrs.get(name) ?? '';
}

/**
 * hasAttribute().
 * @param {HNode} el
 * @param {string} name
 * @returns {boolean}
 */
export function hasAttr(el, name) {
  return el.attrs.has(name);
}

/**
 * Removes a node from its parent (removeChild); a no-op once detached.
 * @param {HNode} n
 */
export function remove(n) {
  const p = n.parent;
  if (p === null) {
    return;
  }
  const i = p.children.indexOf(n);
  if (i !== -1) {
    p.children.splice(i, 1);
  }
  n.parent = null;
}

/**
 * Whether `n` is still inside `root` (not removed with an ancestor).
 * @param {HNode} n
 * @param {HNode} root
 * @returns {boolean}
 */
export function attached(n, root) {
  for (let p = n.parent; p !== null; p = p.parent) {
    if (p === root) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// XML (sitemaps)
// ---------------------------------------------------------------------------------------------

const XML_NAME = /^[A-Za-z_:À-￿][A-Za-z0-9_:.\-·À-￿]*$/;
const XML_ENTITIES = new Map([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"]]);

/**
 * XML text with its references decoded, or null when a reference is not well-formed.
 * @param {string} s
 * @returns {string|null}
 */
function decodeXml(s) {
  if (s.includes('<')) {
    return null;
  }
  let bad = false;
  const out = s.replace(/&([^;]*);?/g, (whole, ref) => {
    if (!whole.endsWith(';')) {
      bad = true;
      return '';
    }
    const m = /^#(?:x([0-9A-Fa-f]+)|([0-9]+))$/.exec(ref);
    if (m) {
      const cp = m[1] !== undefined ? parseInt(m[1], 16) : parseInt(m[2], 10);
      if (!isXmlChar(cp) || (m[1] ?? m[2]).length > 8) {
        bad = true;
        return '';
      }
      return String.fromCodePoint(cp);
    }
    const v = XML_ENTITIES.get(ref);
    if (v === undefined) {
      bad = true;
      return '';
    }
    return v;
  });
  return bad ? null : out;
}

/**
 * Parses a well-formed XML document (DOMDocument::loadXML without a DTD). Null when it is not
 * well-formed: mismatched or unclosed tags, text or a second element outside the root, unquoted
 * or duplicate attributes, bad references, a misplaced XML declaration.
 * @param {string} xml
 * @returns {HNode|null} the root element
 */
export function parseXml(xml) {
  if (xml.startsWith('﻿')) {
    xml = xml.slice(1);
  }
  const doc = node('document');
  /** @type {HNode[]} */
  const stack = [];
  let ok = true;
  let rootSeen = false;
  /** @type {HNode|null} */
  let pending = null;
  let attrName = '';
  let attrValue = '';
  let firstEvent = true;
  const slice = (/** @type {number} */ a, /** @type {number} */ b) => xml.slice(a, b);
  const fail = () => {
    ok = false;
  };
  /** @param {HNode} child */
  const append = (child) => {
    const parent = stack.length > 0 ? stack[stack.length - 1] : doc;
    child.parent = parent;
    parent.children.push(child);
  };
  const open = () => {
    if (pending === null) {
      return null;
    }
    const el = pending;
    pending = null;
    if (stack.length === 0) {
      if (rootSeen) {
        fail();
      }
      rootSeen = true;
    }
    append(el);
    return el;
  };
  const cbs = {
    /** @param {number} a @param {number} b */
    ontext(a, b) {
      const raw = slice(a, b);
      firstEvent = false;
      if (stack.length === 0) {
        if (/[^ \t\n\r]/.test(raw)) {
          fail();
        }
        return;
      }
      const text = decodeXml(raw);
      if (text === null) {
        fail();
        return;
      }
      append(node('text', '', text));
    },
    ontextentity() {},
    /** @param {number} a @param {number} b */
    onopentagname(a, b) {
      firstEvent = false;
      const name = slice(a, b);
      if (!XML_NAME.test(name)) {
        fail();
      }
      pending = node('element', name);
    },
    /** @param {number} a @param {number} b */
    onattribname(a, b) {
      attrName = slice(a, b);
      attrValue = '';
      if (!XML_NAME.test(attrName)) {
        fail();
      }
    },
    /** @param {number} a @param {number} b */
    onattribdata(a, b) {
      attrValue += slice(a, b);
    },
    onattribentity() {},
    /** @param {number} quote */
    onattribend(quote) {
      // QuoteType: 0 no value, 1 unquoted, 2 single, 3 double
      const value = decodeXml(attrValue);
      if (quote < 2 || value === null || pending === null || pending.attrs.has(attrName)) {
        fail();
      } else {
        pending.attrs.set(attrName, value);
      }
      attrValue = '';
    },
    onopentagend() {
      const el = open();
      if (el !== null) {
        stack.push(el);
      }
    },
    onselfclosingtag() {
      open();
    },
    /** @param {number} a @param {number} b */
    onclosetag(a, b) {
      const name = slice(a, b);
      const top = stack.pop();
      if (top === undefined || top.name !== name) {
        fail();
      }
    },
    /** @param {number} a @param {number} b @param {number} offset */
    oncomment(a, b, offset) {
      firstEvent = false;
      if (slice(a, b - offset).includes('--')) {
        fail();
      }
    },
    /** @param {number} a @param {number} b @param {number} offset */
    oncdata(a, b, offset) {
      firstEvent = false;
      if (stack.length === 0) {
        fail();
        return;
      }
      append(node('text', '', slice(a, b - offset)));
    },
    ondeclaration() {
      fail(); // DOCTYPE and other declarations (refused before parsing anyway)
    },
    /** @param {number} a @param {number} b */
    onprocessinginstruction(a, b) {
      const v = slice(a, b);
      if (/^xml(?=[ \t\r\n?]|$)/i.test(v) && (!firstEvent || !/^xml[ \t\r\n]/.test(v))) {
        fail();
      }
      firstEvent = false;
    },
    onend() {},
  };
  const tokenizer = new Tokenizer({ xmlMode: true, decodeEntities: false }, cbs);
  tokenizer.write(xml);
  tokenizer.end();
  if (!ok || stack.length > 0 || !rootSeen) {
    return null;
  }
  return documentElement(doc);
}

/**
 * The local part of an XML name ("image:loc" → "loc").
 * @param {string} name
 * @returns {string}
 */
export function localName(name) {
  const i = name.indexOf(':');
  return i === -1 ? name : name.slice(i + 1);
}
