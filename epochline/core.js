/* Epochline — core time/epoch logic. Pure, dependency-free, testable in Node and the browser. */
(function (global) {
  'use strict';

  function pad(n, w) {
    n = String(n);
    w = w || 2;
    while (n.length < w) n = '0' + n;
    return n;
  }

  // A numeric timestamp: is it seconds or milliseconds since the Unix epoch?
  // Anything with 12+ integer digits (>= 1e11) is milliseconds; otherwise seconds.
  function detectUnit(v) {
    var n = Math.abs(Number(v));
    if (!isFinite(n)) return null;
    return n >= 1e11 ? 'ms' : 's';
  }

  function toEpochMs(value, unit) {
    var n = Number(value);
    if (!isFinite(n)) return NaN;
    return unit === 'ms' ? n : n * 1000;
  }

  function epochToISO(ms) {
    return new Date(ms).toISOString();
  }

  function utcParts(ms) {
    var d = new Date(ms);
    return {
      year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(),
      hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
      ms: d.getUTCMilliseconds(), weekday: d.getUTCDay()
    };
  }

  function localParts(ms) {
    var d = new Date(ms);
    return {
      year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(),
      hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(),
      ms: d.getMilliseconds(), weekday: d.getDay()
    };
  }

  function fmtParts(p) {
    return p.year + '-' + pad(p.month) + '-' + pad(p.day) + ' ' +
      pad(p.hour) + ':' + pad(p.minute) + ':' + pad(p.second) + '.' + pad(p.ms, 3);
  }

  // Format an instant in an IANA time zone using Intl (no network).
  function formatInZone(ms, tz, opts) {
    opts = opts || {};
    var d = new Date(ms);
    var dtf = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      weekday: opts.weekday ? 'short' : undefined
    });
    var parts = {};
    dtf.formatToParts(d).forEach(function (x) { parts[x.type] = x.value; });
    var hh = parts.hour === '24' ? '00' : parts.hour;
    return {
      date: parts.year + '-' + parts.month + '-' + parts.day,
      time: hh + ':' + parts.minute + ':' + parts.second,
      weekday: parts.weekday || '',
      combined: (parts.weekday ? parts.weekday + ', ' : '') +
        parts.year + '-' + parts.month + '-' + parts.day + ' ' +
        hh + ':' + parts.minute + ':' + parts.second
    };
  }

  // UTC offset (minutes, east positive) of a zone at a given instant.
  function zoneOffsetMinutes(ms, tz) {
    var dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    });
    var p = {};
    dtf.formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    var hour = (+p.hour === 24) ? 0 : +p.hour;
    var asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, hour, +p.minute, +p.second);
    // Round to the minute to absorb sub-second drift.
    return Math.round((asUTC - Math.floor(ms / 1000) * 1000) / 60000);
  }

  function formatOffset(mins) {
    var sign = mins >= 0 ? '+' : '-';
    var a = Math.abs(mins);
    return 'UTC' + sign + pad(Math.floor(a / 60)) + ':' + pad(a % 60);
  }

  // Human relative time: "in 3 hours" / "2 days ago" / "now".
  function relativeTime(ms, nowMs) {
    if (nowMs == null) nowMs = Date.now();
    var diff = ms - nowMs; // future positive
    var ad = Math.abs(diff);
    var sec = 1000, min = 60 * sec, hr = 60 * min, day = 24 * hr,
      wk = 7 * day, mo = 30 * day, yr = 365 * day;
    var unit, val;
    if (ad < min) { unit = 'second'; val = Math.round(ad / sec); }
    else if (ad < hr) { unit = 'minute'; val = Math.round(ad / min); }
    else if (ad < day) { unit = 'hour'; val = Math.round(ad / hr); }
    else if (ad < wk) { unit = 'day'; val = Math.round(ad / day); }
    else if (ad < mo) { unit = 'week'; val = Math.round(ad / wk); }
    else if (ad < yr) { unit = 'month'; val = Math.round(ad / mo); }
    else { unit = 'year'; val = Math.round(ad / yr); }
    if (val === 0) return 'now';
    var plural = (val === 1) ? unit : unit + 's';
    return diff >= 0 ? ('in ' + val + ' ' + plural) : (val + ' ' + plural + ' ago');
  }

  // Parse a date-time string to epoch ms. UTC unless an explicit zone is present.
  // Accepts ISO 8601 (with Z / offset), "YYYY-MM-DD", "YYYY-MM-DD HH:MM[:SS[.fff]]".
  function parseDateTime(str) {
    if (str == null) return { ok: false, error: 'empty' };
    var s = String(str).trim();
    if (!s) return { ok: false, error: 'empty' };
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/);
    if (m) {
      var y = +m[1], mo = +m[2], da = +m[3],
        hh = +(m[4] || 0), mi = +(m[5] || 0), se = +(m[6] || 0), msf = +(m[7] || 0);
      if (mo < 1 || mo > 12 || da < 1 || da > 31 || hh > 23 || mi > 59 || se > 59)
        return { ok: false, error: 'field out of range' };
      var ms = Date.UTC(y, mo - 1, da, hh, mi, se, msf);
      var d = new Date(ms);
      if (d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== da || d.getUTCFullYear() !== y)
        return { ok: false, error: 'invalid calendar date' };
      return { ok: true, ms: ms };
    }
    var t = Date.parse(s);
    if (isNaN(t)) return { ok: false, error: 'unrecognized format' };
    return { ok: true, ms: t };
  }

  var api = {
    pad: pad, detectUnit: detectUnit, toEpochMs: toEpochMs, epochToISO: epochToISO,
    utcParts: utcParts, localParts: localParts, fmtParts: fmtParts,
    formatInZone: formatInZone, zoneOffsetMinutes: zoneOffsetMinutes,
    formatOffset: formatOffset, relativeTime: relativeTime, parseDateTime: parseDateTime
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.EpochCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
