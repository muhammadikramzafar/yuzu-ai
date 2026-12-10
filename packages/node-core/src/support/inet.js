// @ts-check
/**
 * PHP inet_pton()/inet_ntop() and FILTER_VALIDATE_IP (spec/v0.3.md 3.2), with glibc's textual
 * forms (PHP on Linux calls glibc): no zone ids, no leading zeros in IPv4 octets (also inside
 * IPv6), no short IPv4 forms ("1.2.3"), at most one "::", hex groups of 1–4 digits.
 */

/**
 * glibc inet_pton4 over code units [from, to).
 * @param {string} s
 * @param {number} from
 * @param {number} to
 * @returns {number[]|null}
 */
function pton4(s, from, to) {
  const out = [0, 0, 0, 0];
  let sawDigit = false;
  let octets = 0;
  let tp = 0;
  for (let i = from; i < to; i++) {
    const ch = s.charCodeAt(i);
    if (ch >= 48 && ch <= 57) {
      const next = out[tp] * 10 + (ch - 48);
      if (sawDigit && out[tp] === 0) {
        return null; // leading zero
      }
      if (next > 255) {
        return null;
      }
      out[tp] = next;
      if (!sawDigit) {
        if (++octets > 4) {
          return null;
        }
        sawDigit = true;
      }
    } else if (ch === 46 && sawDigit) {
      if (octets === 4) {
        return null;
      }
      tp++;
      out[tp] = 0;
      sawDigit = false;
    } else {
      return null;
    }
  }
  return octets < 4 ? null : out;
}

/**
 * @param {number} ch
 * @returns {number}
 */
function hexValue(ch) {
  if (ch >= 48 && ch <= 57) {
    return ch - 48;
  }
  if (ch >= 97 && ch <= 102) {
    return ch - 87;
  }
  if (ch >= 65 && ch <= 70) {
    return ch - 55;
  }
  return -1;
}

/**
 * glibc inet_pton6.
 * @param {string} s
 * @returns {Uint8Array|null}
 */
function pton6(s) {
  const tmp = new Uint8Array(16);
  const end = 16;
  let tp = 0;
  /** @type {number|null} */
  let colonp = null;
  let i = 0;
  const n = s.length;
  if (n === 0) {
    return null;
  }
  if (s.charCodeAt(0) === 58) {
    i++;
    if (i === n || s.charCodeAt(i) !== 58) {
      return null;
    }
  }
  let curtok = i;
  let xdigits = 0;
  let val = 0;
  while (i < n) {
    const ch = s.charCodeAt(i++);
    const digit = hexValue(ch);
    if (digit >= 0) {
      if (xdigits === 4) {
        return null;
      }
      val = (val << 4) | digit;
      if (val > 0xffff) {
        return null;
      }
      xdigits++;
      continue;
    }
    if (ch === 58) {
      curtok = i;
      if (xdigits === 0) {
        if (colonp !== null) {
          return null;
        }
        colonp = tp;
        continue;
      } else if (i === n) {
        return null;
      }
      if (tp + 2 > end) {
        return null;
      }
      tmp[tp++] = (val >> 8) & 0xff;
      tmp[tp++] = val & 0xff;
      xdigits = 0;
      val = 0;
      continue;
    }
    if (ch === 46 && tp + 4 <= end) {
      const v4 = pton4(s, curtok, n);
      if (v4 !== null) {
        tmp.set(v4, tp);
        tp += 4;
        xdigits = 0;
        break;
      }
    }
    return null;
  }
  if (xdigits > 0) {
    if (tp + 2 > end) {
      return null;
    }
    tmp[tp++] = (val >> 8) & 0xff;
    tmp[tp++] = val & 0xff;
  }
  if (colonp !== null) {
    if (tp === end) {
      return null; // "::" would expand to a zero-width field
    }
    const moved = tp - colonp;
    tmp.copyWithin(end - moved, colonp, tp);
    tmp.fill(0, colonp, end - moved);
    tp = end;
  }
  return tp === end ? tmp : null;
}

/**
 * PHP inet_pton(): 4 or 16 bytes, or null (PHP false). The string is cut at a NUL character,
 * as the C call sees it. A ':' makes it IPv6, else a '.' makes it IPv4, else it fails.
 * @param {string} ip
 * @returns {Uint8Array|null}
 */
export function inetPton(ip) {
  if (typeof ip !== 'string') {
    return null;
  }
  const nul = ip.indexOf('\0');
  const s = nul === -1 ? ip : ip.slice(0, nul);
  if (s.includes(':')) {
    return pton6(s);
  }
  if (s.includes('.')) {
    const v4 = pton4(s, 0, s.length);
    return v4 === null ? null : Uint8Array.from(v4);
  }
  return null;
}

/**
 * PHP inet_ntop() (glibc output): dotted quad for 4 bytes; for 16 bytes lower-case hex groups
 * without leading zeros, the longest run (≥ 2) of zero groups as "::" (the first on a tie), and
 * "::a.b.c.d" / "::ffff:a.b.c.d" for IPv4-compatible and IPv4-mapped addresses. null for any
 * other length.
 * @param {Uint8Array} bytes
 * @returns {string|null}
 */
export function inetNtop(bytes) {
  if (bytes.length === 4) {
    return `${bytes[0]}.${bytes[1]}.${bytes[2]}.${bytes[3]}`;
  }
  if (bytes.length !== 16) {
    return null;
  }
  const words = [];
  for (let i = 0; i < 16; i += 2) {
    words.push((bytes[i] << 8) | bytes[i + 1]);
  }
  let bestBase = -1;
  let bestLen = 0;
  let curBase = -1;
  let curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (words[i] === 0) {
      if (curBase === -1) {
        curBase = i;
        curLen = 1;
      } else {
        curLen++;
      }
    } else if (curBase !== -1) {
      if (bestBase === -1 || curLen > bestLen) {
        bestBase = curBase;
        bestLen = curLen;
      }
      curBase = -1;
    }
  }
  if (curBase !== -1 && (bestBase === -1 || curLen > bestLen)) {
    bestBase = curBase;
    bestLen = curLen;
  }
  if (bestBase !== -1 && bestLen < 2) {
    bestBase = -1;
  }
  let out = '';
  for (let i = 0; i < 8; i++) {
    if (bestBase !== -1 && i >= bestBase && i < bestBase + bestLen) {
      if (i === bestBase) {
        out += ':';
      }
      continue;
    }
    if (i !== 0) {
      out += ':';
    }
    if (i === 6 && bestBase === 0 && (bestLen === 6 || (bestLen === 5 && words[5] === 0xffff))) {
      out += `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
      break;
    }
    out += words[i].toString(16);
  }
  if (bestBase !== -1 && bestBase + bestLen === 8) {
    out += ':';
  }
  return out;
}

/**
 * filter_var($ip, FILTER_VALIDATE_IP) without flags: the address when it is a valid IPv4 or
 * IPv6 address, else null (PHP false). PHP's own parser agrees with inetPton() on the forms
 * Yuzu meets (no zone ids, no leading zeros in IPv4).
 * @param {string} ip
 * @returns {string|null}
 */
export function phpValidateIp(ip) {
  if (typeof ip !== 'string' || ip.includes('\0')) {
    return null;
  }
  return inetPton(ip) === null ? null : ip;
}

/**
 * An IPv4-mapped IPv6 address (::ffff:a.b.c.d, any textual form) as its IPv4 form; any other
 * input unchanged. Used by fromWebRequest() and Crypto.hashIp() (spec/v0.3.md 22 item 2).
 * @param {string} ip
 * @returns {string}
 */
export function unmapIpv4(ip) {
  const packed = inetPton(ip);
  if (packed === null || packed.length !== 16) {
    return ip;
  }
  for (let i = 0; i < 10; i++) {
    if (packed[i] !== 0) {
      return ip;
    }
  }
  if (packed[10] !== 0xff || packed[11] !== 0xff) {
    return ip;
  }
  return `${packed[12]}.${packed[13]}.${packed[14]}.${packed[15]}`;
}
