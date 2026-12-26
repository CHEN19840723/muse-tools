/*
 * JWTKit — core engine.
 *
 * Pure decoding + real WebCrypto signature verification. No DOM, no network,
 * no storage, no globals beyond this file's own scope.
 *
 * Design rules that are hard requirements, not nice-to-haves:
 *   1. base64url is decoded by a real, validating decoder — invalid alphabet,
 *      impossible length (len % 4 === 1) and truncated input are reported,
 *      never silently "best-effort" decoded into garbage.
 *   2. Signature verification is actually performed with WebCrypto. HMAC
 *      (HS256/384/512), RSA (RS256/384/512, PS256/384/512) and ECDSA
 *      (ES256/384/512) are supported. A token that merely *claims* a valid
 *      signature is never reported as verified.
 *   3. `alg: none` is surfaced as a critical diagnostic. An unsigned token can
 *      never verify, so a downgrade attack cannot masquerade as success.
 *   4. Time claims (exp / nbf / iat) are rendered both as absolute ISO times
 *      and as a relative "expired 3h ago" so a human can read them at a glance.
 *   5. Every call returns a machine-readable reason code so UI and any future
 *      API can branch without string matching, and the engine is total: bad
 *      input yields a diagnostic, never an exception.
 */
;(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.JWTKit = factory()
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  // ---------------------------------------------------------------- reason codes

  var REASONS = [
    'empty_input',
    'ok',
    'malformed_token',
    'unsupported_jwe',
    'bad_base64url',
    'bad_json',
    'not_an_object'
  ]

  var VERIFY_REASONS = [
    'signature_valid',
    'signature_invalid',
    'unsupported_alg',
    'alg_none',
    'missing_key',
    'invalid_key',
    'no_signature',
    'malformed_token'
  ]

  // ---------------------------------------------------------------- algorithms

  // family: hmac | rsa-pkcs1 | rsa-pss | ec
  var ALGS = {
    HS256: { family: 'hmac', hashName: 'SHA-256', bits: 256 },
    HS384: { family: 'hmac', hashName: 'SHA-384', bits: 384 },
    HS512: { family: 'hmac', hashName: 'SHA-512', bits: 512 },
    RS256: { family: 'rsa-pkcs1', hashName: 'SHA-256', bits: 256 },
    RS384: { family: 'rsa-pkcs1', hashName: 'SHA-384', bits: 384 },
    RS512: { family: 'rsa-pkcs1', hashName: 'SHA-512', bits: 512 },
    PS256: { family: 'rsa-pss', hashName: 'SHA-256', bits: 256, saltLength: 32 },
    PS384: { family: 'rsa-pss', hashName: 'SHA-384', bits: 384, saltLength: 48 },
    PS512: { family: 'rsa-pss', hashName: 'SHA-512', bits: 512, saltLength: 64 },
    ES256: { family: 'ec', hashName: 'SHA-256', bits: 256, namedCurve: 'P-256' },
    ES384: { family: 'ec', hashName: 'SHA-384', bits: 384, namedCurve: 'P-384' },
    ES512: { family: 'ec', hashName: 'SHA-512', bits: 512, namedCurve: 'P-521' }
  }

  function supportedAlgs() { return Object.keys(ALGS) }

  function algSpec(alg) {
    if (typeof alg !== 'string') return null
    return ALGS[alg.toUpperCase()] || null
  }

  // --------------------------------------------------------------- base64url

  var B64URL_RE = /^[A-Za-z0-9_-]*$/

  // Decode a base64url string into a Uint8Array. Validating: rejects characters
  // outside the URL-safe alphabet and the impossible length where len % 4 === 1.
  function b64urlToBytes(str) {
    if (typeof str !== 'string') return { ok: false, reason: 'bad_base64url', detail: 'not a string' }
    if (!B64URL_RE.test(str)) return { ok: false, reason: 'bad_base64url', detail: 'contains a character outside A-Z a-z 0-9 - _' }
    if (str.length % 4 === 1) return { ok: false, reason: 'bad_base64url', detail: 'impossible length (len % 4 === 1)' }
    var s = str.replace(/-/g, '+').replace(/_/g, '/')
    var pad = s.length % 4
    if (pad) s += new Array(5 - pad).join('=')
    var bytes
    try {
      if (typeof atob === 'function') {
        var bin = atob(s)
        bytes = new Uint8Array(bin.length)
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      } else if (typeof Buffer !== 'undefined') {
        bytes = Uint8Array.from(Buffer.from(s, 'base64'))
      } else {
        return { ok: false, reason: 'bad_base64url', detail: 'no base64 decoder available' }
      }
    } catch (e) {
      return { ok: false, reason: 'bad_base64url', detail: 'could not decode: ' + (e && e.message ? e.message : String(e)) }
    }
    return { ok: true, bytes: bytes }
  }

  function bytesToB64url(bytes) {
    var bin = ''
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
    var b64
    if (typeof btoa === 'function') b64 = btoa(bin)
    else b64 = Buffer.from(bytes).toString('base64')
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }

  function stringToBytes(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str)
    return Uint8Array.from(Buffer.from(str, 'utf8'))
  }

  function bytesToJson(bytes) {
    var text
    try {
      if (typeof TextDecoder !== 'undefined') text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      else text = Buffer.from(bytes).toString('utf8')
    } catch (e) {
      return { ok: false, reason: 'bad_json', detail: 'payload is not valid UTF-8' }
    }
    try {
      return { ok: true, value: JSON.parse(text), text: text }
    } catch (e) {
      return { ok: false, reason: 'bad_json', detail: 'not valid JSON: ' + (e && e.message ? e.message : String(e)) }
    }
  }

  // --------------------------------------------------------------- time claims

  function humanTime(seconds) {
    if (typeof seconds !== 'number' || !isFinite(seconds)) return null
    var d = new Date(seconds * 1000)
    if (isNaN(d.getTime())) return null
    return d.toISOString()
  }

  // Difference in seconds rendered as a compact relative phrase.
  function relative(seconds) {
    var abs = Math.abs(Math.round(seconds))
    var units = [
      ['year', 31536000], ['month', 2592000], ['day', 86400],
      ['hour', 3600], ['minute', 60], ['second', 1]
    ]
    for (var i = 0; i < units.length; i++) {
      var name = units[i][0], size = units[i][1]
      if (abs >= size || size === 1) {
        var n = Math.floor(abs / size)
        // Round up so "59 seconds" does not read as "0 minutes".
        if (n === 0) n = 1
        return n + ' ' + name + (n === 1 ? '' : 's')
      }
    }
    return abs + ' seconds'
  }

  // Status of a single time claim relative to a reference time (seconds).
  function timeClaimStatus(name, value, now) {
    if (typeof value !== 'number' || !isFinite(value)) {
      return { code: 'invalid', label: 'not a number', tone: 'warn' }
    }
    var delta = value - now // positive = in the future
    if (name === 'exp') {
      if (delta <= 0) return { code: 'expired', label: 'expired ' + relative(-delta) + ' ago', tone: 'bad' }
      return { code: 'valid', label: 'valid for ' + relative(delta), tone: 'good' }
    }
    if (name === 'nbf') {
      if (delta > 0) return { code: 'not_yet_valid', label: 'not valid for ' + relative(delta), tone: 'warn' }
      return { code: 'valid', label: 'valid (started ' + relative(-delta) + ' ago)', tone: 'good' }
    }
    if (name === 'iat') {
      if (delta > 0) return { code: 'future', label: 'issued ' + relative(delta) + ' in the future', tone: 'warn' }
      return { code: 'ok', label: 'issued ' + relative(-delta) + ' ago', tone: 'neutral' }
    }
    return { code: 'ok', label: '', tone: 'neutral' }
  }

  var TIME_CLAIMS = { exp: true, nbf: true, iat: true }
  var REGISTERED_ORDER = ['iss', 'sub', 'aud', 'exp', 'nbf', 'iat', 'jti']

  // --------------------------------------------------------------- decoding

  function emptyDiagnostics() { return [] }

  function decode(token) {
    var result = {
      ok: false,
      reason: 'empty_input',
      token: typeof token === 'string' ? token : '',
      parts: { headerRaw: '', payloadRaw: '', signatureRaw: '' },
      header: null,
      payload: null,
      payloadText: '',
      signatureBytes: null,
      signatureB64url: '',
      algorithm: '',
      diagnostics: emptyDiagnostics(),
      claims: [],
      timeSummary: null,
      stats: { headerKeys: 0, payloadKeys: 0, hasSignature: false, segmentCount: 0 }
    }

    if (typeof token !== 'string' || token.trim() === '') {
      return result
    }

    var raw = token.trim()
    var segments = raw.split('.')
    result.stats.segmentCount = segments.length

    if (segments.length === 5) {
      result.reason = 'unsupported_jwe'
      result.diagnostics.push({
        code: 'unsupported_jwe', severity: 'error',
        message: 'This looks like a JWE (5 segments). JWTKit handles signed JWTs (3 segments) only.'
      })
      return result
    }
    if (segments.length !== 3) {
      result.reason = 'malformed_token'
      result.diagnostics.push({
        code: 'malformed_token', severity: 'error',
        message: 'A signed JWT must have exactly 3 dot-separated segments; this has ' + segments.length + '.'
      })
      return result
    }

    result.parts.headerRaw = segments[0]
    result.parts.payloadRaw = segments[1]
    result.parts.signatureRaw = segments[2]
    result.signatureB64url = segments[2]
    result.stats.hasSignature = segments[2].length > 0

    // Header ---------------------------------------------------------------
    var h = b64urlToBytes(segments[0])
    if (!h.ok) {
      result.reason = 'bad_base64url'
      result.diagnostics.push({ code: 'bad_base64url', severity: 'error', message: 'Header is not valid base64url: ' + h.detail })
      return result
    }
    var hj = bytesToJson(h.bytes)
    if (!hj.ok) {
      result.reason = 'bad_json'
      result.diagnostics.push({ code: 'bad_json', severity: 'error', message: 'Header is not valid JSON: ' + hj.detail })
      return result
    }
    if (!hj.value || typeof hj.value !== 'object' || Array.isArray(hj.value)) {
      result.reason = 'not_an_object'
      result.diagnostics.push({ code: 'not_an_object', severity: 'error', message: 'Header JSON is not an object.' })
      return result
    }
    result.header = hj.value
    result.stats.headerKeys = Object.keys(hj.value).length
    result.algorithm = typeof hj.value.alg === 'string' ? hj.value.alg : ''

    // Payload --------------------------------------------------------------
    var p = b64urlToBytes(segments[1])
    if (!p.ok) {
      result.reason = 'bad_base64url'
      result.diagnostics.push({ code: 'bad_base64url', severity: 'error', message: 'Payload is not valid base64url: ' + p.detail })
      return result
    }
    var pj = bytesToJson(p.bytes)
    if (!pj.ok) {
      result.reason = 'bad_json'
      result.diagnostics.push({ code: 'bad_json', severity: 'error', message: 'Payload is not valid JSON: ' + pj.detail })
      return result
    }
    result.payload = pj.value
    result.payloadText = pj.text
    if (pj.value && typeof pj.value === 'object' && !Array.isArray(pj.value)) {
      result.stats.payloadKeys = Object.keys(pj.value).length
    }

    // Signature ------------------------------------------------------------
    var sig = b64urlToBytes(segments[2])
    if (!sig.ok) {
      result.reason = 'bad_base64url'
      result.diagnostics.push({ code: 'bad_base64url', severity: 'error', message: 'Signature is not valid base64url: ' + sig.detail })
      return result
    }
    result.signatureBytes = sig.bytes

    // Header-driven diagnostics -------------------------------------------
    if (result.algorithm === 'none') {
      result.diagnostics.push({
        code: 'alg_none', severity: 'critical',
        message: 'alg is "none": this token is UNSIGNED and can never verify. Treat it as untrusted.'
      })
    } else if (result.algorithm && !algSpec(result.algorithm)) {
      result.diagnostics.push({
        code: 'unsupported_alg', severity: 'warn',
        message: 'Algorithm "' + result.algorithm + '" is not one JWTKit can verify. Decoding still works.'
      })
    } else if (!result.algorithm) {
      result.diagnostics.push({
        code: 'missing_alg', severity: 'warn',
        message: 'The header has no "alg" field. A JWT must declare its algorithm.'
      })
    }

    // Claims + time summary ------------------------------------------------
    result.claims = describeClaims(result.payload)
    result.timeSummary = timeSummary(result.payload)

    result.ok = true
    result.reason = 'ok'
    return result
  }

  // --------------------------------------------------------------- claims

  function describeClaims(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return []
    var keys = Object.keys(payload)
    var ordered = []
    REGISTERED_ORDER.forEach(function (k) { if (keys.indexOf(k) !== -1) ordered.push(k) })
    keys.forEach(function (k) { if (ordered.indexOf(k) === -1) ordered.push(k) })
    var now = Math.floor(Date.now() / 1000)
    return ordered.map(function (k) {
      var v = payload[k]
      var isTime = !!TIME_CLAIMS[k]
      var human = null
      var status = null
      if (isTime) {
        human = humanTime(v)
        status = timeClaimStatus(k, v, now)
      }
      return { name: k, value: v, isTime: isTime, human: human, status: status }
    })
  }

  // A one-line summary of the token's time validity.
  function timeSummary(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { code: 'no_claims', tone: 'neutral', message: 'Payload is not an object, so there are no claims to read.' }
    }
    var now = Math.floor(Date.now() / 1000)
    var hasExp = typeof payload.exp === 'number'
    var hasNbf = typeof payload.nbf === 'number'
    if (hasExp) {
      var d = payload.exp - now
      if (d <= 0) return { code: 'expired', tone: 'bad', message: 'Expired ' + relative(-d) + ' ago (' + humanTime(payload.exp) + ').' }
      return { code: 'valid', tone: 'good', message: 'Valid for ' + relative(d) + ' (expires ' + humanTime(payload.exp) + ').' }
    }
    if (hasNbf && payload.nbf - now > 0) {
      return { code: 'not_yet_valid', tone: 'warn', message: 'Not valid until ' + humanTime(payload.nbf) + ' (' + relative(payload.nbf - now) + ' from now).' }
    }
    return { code: 'no_exp', tone: 'warn', message: 'No exp claim: this token does not expire.' }
  }

  // --------------------------------------------------------------- verdict

  function verdict(result) {
    if (!result) return 'Nothing to decode.'
    if (result.reason === 'empty_input') return 'Paste a JWT above to decode it.'
    if (!result.ok) {
      switch (result.reason) {
        case 'malformed_token': return 'Not a signed JWT: it must have three dot-separated segments.'
        case 'unsupported_jwe': return 'This is a JWE (encrypted token), not a signed JWT. JWTKit handles signed JWTs only.'
        case 'bad_base64url': return 'A segment is not valid base64url, so it cannot be decoded.'
        case 'bad_json': return 'A decoded segment is not valid JSON.'
        case 'not_an_object': return 'The header decoded to something other than a JSON object.'
        default: return 'Could not decode this token (' + result.reason + ').'
      }
    }
    var parts = ['Decoded ' + (result.algorithm || 'no-alg') + ' token.']
    if (result.timeSummary) parts.push(result.timeSummary.message)
    return parts.join(' ')
  }

  // --------------------------------------------------------------- verify

  function getSubtle() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) return globalThis.crypto.subtle
    return null
  }

  // PEM uses standard base64 (alphabet includes '+', '/' and '='). Decode it
  // with a plain standard-base64 path, not the URL-safe decoder.
  function pemToDer(pem) {
    var m = /-----BEGIN [^-]+-----([\s\S]*?)-----END [^-]+-----/.exec(pem)
    if (!m) return null
    var b64 = m[1].replace(/[\s\r\n]+/g, '')
    if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return null
    try {
      var bytes
      if (typeof Buffer !== 'undefined') {
        bytes = Uint8Array.from(Buffer.from(b64, 'base64'))
      } else if (typeof atob === 'function') {
        var bin = atob(b64)
        bytes = new Uint8Array(bin.length)
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      } else {
        return null
      }
      if (!bytes.length) return null
      return { ok: true, bytes: bytes }
    } catch (e) {
      return null
    }
  }

  function buildImportParams(spec) {
    if (spec.family === 'rsa-pkcs1') return { name: 'RSASSA-PKCS1-v1_5', hash: spec.hashName }
    if (spec.family === 'rsa-pss') return { name: 'RSA-PSS', hash: spec.hashName }
    if (spec.family === 'ec') return { name: 'ECDSA', namedCurve: spec.namedCurve }
    return null
  }

  function buildVerifyParams(spec) {
    if (spec.family === 'rsa-pkcs1') return { name: 'RSASSA-PKCS1-v1_5' }
    if (spec.family === 'rsa-pss') return { name: 'RSA-PSS', saltLength: spec.saltLength }
    if (spec.family === 'ec') return { name: 'ECDSA', hash: spec.hashName }
    return null
  }

  async function importAsymmetricKey(keyText, spec) {
    var subtle = getSubtle()
    var trimmed = String(keyText).trim()
    var importParams = buildImportParams(spec)
    if (trimmed.charAt(0) === '{') {
      var jwk
      try { jwk = JSON.parse(trimmed) } catch (e) {
        throw new Error('key looks like JSON but could not be parsed: ' + e.message)
      }
      return subtle.importKey('jwk', jwk, importParams, false, ['verify'])
    }
    var der = pemToDer(trimmed)
    if (!der) throw new Error('key is neither a JWK (JSON) nor a PEM block')
    return subtle.importKey('spki', der.bytes, importParams, false, ['verify'])
  }

  // verify(token, { key }) -> Promise<{attempted, valid, reason, message}>
  async function verify(token, opts) {
    opts = opts || {}
    var dec = decode(token)
    if (!dec.ok) {
      return { attempted: false, valid: false, reason: dec.reason, message: 'Token could not be decoded, so nothing was verified.' }
    }
    var alg = dec.algorithm
    if (alg === 'none') {
      return { attempted: false, valid: false, reason: 'alg_none', message: 'alg is "none": an unsigned token can never verify.' }
    }
    var spec = algSpec(alg)
    if (!spec) {
      return { attempted: false, valid: false, reason: 'unsupported_alg', message: 'Algorithm ' + (alg || '(missing)') + ' is not supported for verification.' }
    }
    var keyText = opts.key
    if (keyText === undefined || keyText === null || String(keyText) === '') {
      return { attempted: false, valid: false, reason: 'missing_key', message: 'Enter a ' + (spec.family === 'hmac' ? 'secret' : 'public key (PEM or JWK)') + ' to verify.' }
    }
    var subtle = getSubtle()
    if (!subtle) {
      return { attempted: false, valid: false, reason: 'invalid_key', message: 'WebCrypto is not available in this environment.' }
    }
    var sig = dec.signatureBytes
    if (!sig || sig.length === 0) {
      return { attempted: false, valid: false, reason: 'no_signature', message: 'This token has an empty signature.' }
    }
    var signingInput = dec.parts.headerRaw + '.' + dec.parts.payloadRaw
    var data = stringToBytes(signingInput)
    try {
      if (spec.family === 'hmac') {
        var keyBytes = stringToBytes(String(keyText))
        var hmacKey = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: spec.hashName }, false, ['verify'])
        var okHmac = await subtle.verify({ name: 'HMAC' }, hmacKey, sig, data)
        return okHmac
          ? { attempted: true, valid: true, reason: 'signature_valid', message: alg + ' signature is valid for this secret.' }
          : { attempted: true, valid: false, reason: 'signature_invalid', message: alg + ' signature does not match this secret.' }
      }
      var asymKey = await importAsymmetricKey(String(keyText), spec)
      var okAsym = await subtle.verify(buildVerifyParams(spec), asymKey, sig, data)
      return okAsym
        ? { attempted: true, valid: true, reason: 'signature_valid', message: alg + ' signature is valid for this public key.' }
        : { attempted: true, valid: false, reason: 'signature_invalid', message: alg + ' signature does not match this public key.' }
    } catch (err) {
      return { attempted: true, valid: false, reason: 'invalid_key', message: 'Could not use this key: ' + (err && err.message ? err.message : String(err)) }
    }
  }

  // ------------------------------------------------------------------ export

  return {
    REASONS: REASONS,
    VERIFY_REASONS: VERIFY_REASONS,
    supportedAlgs: supportedAlgs,
    algSpec: algSpec,
    b64urlToBytes: b64urlToBytes,
    bytesToB64url: bytesToB64url,
    decode: decode,
    describeClaims: describeClaims,
    timeSummary: timeSummary,
    timeClaimStatus: timeClaimStatus,
    humanTime: humanTime,
    relative: relative,
    verdict: verdict,
    verify: verify
  }
})
