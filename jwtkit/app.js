/*
 * JWTKit — UI layer.
 *
 * The UI owns no crypto or parsing logic. It calls JWTKit.decode() and
 * JWTKit.verify() and renders what comes back. The token and key only ever
 * live in the DOM: no fetch, no storage, no console logging of their contents.
 */
;(function () {
  'use strict'

  var tokenEl = document.getElementById('token')
  var verdictEl = document.getElementById('verdict')
  var diagEl = document.getElementById('diag')
  var timeBanner = document.getElementById('time-banner')
  var decoded = document.getElementById('decoded')
  var headerJson = document.getElementById('header-json')
  var payloadJson = document.getElementById('payload-json')
  var claimsPane = document.getElementById('claims-pane')
  var claimsBody = document.querySelector('#claims tbody')
  var sigPane = document.getElementById('sig-pane')
  var sigB64 = document.getElementById('sig-b64')
  var sigAlg = document.getElementById('sig-alg')
  var keyEl = document.getElementById('key')
  var verifyBtn = document.getElementById('verify')
  var verifyResult = document.getElementById('verify-result')
  var tokenMeta = document.getElementById('token-meta')

  var lastDecoded = null
  var lastVerifyToken = ''

  // ----------------------------------------------------------- example minting
  //
  // We mint a fresh, genuinely-signed HS256 token on demand so the expiry is
  // always in the future when the user clicks. Signing uses the *symmetric*
  // path only (a fixed demo secret), so it never touches asymmetric key state.
  var DEMO_SECRET = 'jwtkit-demo-secret-please-change'
  var SAMPLE_PAYLOAD = {
    iss: 'https://auth.example.com',
    sub: 'user_8f3a91',
    aud: ['api.example.com', 'web'],
    role: 'admin',
    scope: ['read:users', 'write:users'],
    iat: 0, exp: 0, jti: 'b7c1e2f4-9a2d-4c33-8f11-2e5a6d9c0b77'
  }

  function b64urlFromBytes(bytes) {
    var bin = ''
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  function b64urlFromJson(obj) {
    return b64urlFromBytes(new TextEncoder().encode(JSON.stringify(obj)))
  }

  async function loadExample() {
    var now = Math.floor(Date.now() / 1000)
    var payload = Object.assign({}, SAMPLE_PAYLOAD, { iat: now - 120, exp: now + 3600 })
    var header = { alg: 'HS256', typ: 'JWT' }
    var h = b64urlFromJson(header)
    var p = b64urlFromJson(payload)
    var data = h + '.' + p
    var token
    try {
      var subtle = window.crypto && window.crypto.subtle
      if (!subtle) throw new Error('no WebCrypto')
      var key = await subtle.importKey('raw', new TextEncoder().encode(DEMO_SECRET),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
      var sig = await subtle.sign({ name: 'HMAC' }, key, new TextEncoder().encode(data))
      token = data + '.' + b64urlFromBytes(new Uint8Array(sig))
    } catch (e) {
      // Very old browser without WebCrypto: fall back to a pre-signed token.
      token = FALLBACK_TOKEN
    }
    tokenEl.value = token
    keyEl.value = DEMO_SECRET
    run()
    tokenEl.focus()
  }

  // Pre-signed fallback (expires 2027) for browsers without WebCrypto. Only
  // used by the example button; verification still requires WebCrypto.
  var FALLBACK_TOKEN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJodHRwczovL2F1dGguZXhhbXBsZS5jb20iLCJzdWIiOiJ1c2VyXzhmM2E5MSIsImF1ZCI6WyJhcGkuZXhhbXBsZS5jb20iLCJ3ZWIiXSwicm9sZSI6ImFkbWluIiwic2NvcGUiOlsicmVhZDp1c2VycyIsIndyaXRlOnVzZXJzIl0sImlhdCI6MTc5ODIxNDc1NywiZXhwIjoxNzk4MjE4NDc3LCJqdGkiOiJiN2MxZTJmNC05YTJkLTRjMzMtOGYxMS0yZTVhNmQ5YzBiNzcifQ.EVlurUhk0V9tGKrD7X0Aq4OvJaC9qq7msBYDRh1SqME'

  // ----------------------------------------------------------------- rendering
  function show(el, on) { el.hidden = !on }
  function clearChildren(el) { while (el.firstChild) el.removeChild(el.firstChild) }

  function prettyJson(obj) {
    try { return JSON.stringify(obj, null, 2) } catch (e) { return String(obj) }
  }

  function toneClass(tone) {
    return tone === 'good' ? 'ok' : tone === 'bad' ? 'bad' : tone === 'warn' ? 'warn' : 'neutral'
  }

  function render(result) {
    lastDecoded = result
    clearChildren(verdictEl)
    verdictEl.className = 'verdict'
    clearChildren(diagEl)
    timeBanner.hidden = true
    clearChildren(timeBanner)

    // Token meta
    tokenMeta.textContent = tokenEl.value.trim() === '' ? '' :
      result.stats.segmentCount + ' segment' + (result.stats.segmentCount === 1 ? '' : 's') +
      (result.algorithm ? ' \u00b7 ' + result.algorithm : '')

    if (!result.ok) {
      // empty or broken — collapse everything
      show(decoded, false); show(claimsPane, false); show(sigPane, false)
      verdictEl.classList.add(result.reason === 'empty_input' ? 'idle' : 'warn')
      var vt = document.createElement('span')
      vt.className = 'vtext'
      vt.textContent = JWTKit.verdict(result)
      verdictEl.appendChild(vt)
      if (result.diagnostics && result.diagnostics.length) {
        show(diagEl, true)
        renderDiagnostics(diagEl, result.diagnostics)
      }
      return
    }

    // verdict line
    verdictEl.classList.add('ok')
    var v = document.createElement('span')
    v.className = 'vtext'
    v.textContent = JWTKit.verdict(result)
    verdictEl.appendChild(v)

    // header + payload
    headerJson.textContent = prettyJson(result.header)
    payloadJson.textContent = prettyJson(result.payload)
    show(decoded, true)

    // claims
    clearChildren(claimsBody)
    if (result.claims.length) {
      result.claims.forEach(function (c) { claimsBody.appendChild(claimRow(c)) })
      show(claimsPane, true)
    } else {
      show(claimsPane, false)
    }

    // time banner (only when a time summary is meaningful)
    if (result.timeSummary && result.timeSummary.tone && result.timeSummary.tone !== 'neutral') {
      timeBanner.hidden = false
      timeBanner.className = 'timebanner ' + toneClass(result.timeSummary.tone)
      var dot = document.createElement('span')
      dot.className = 'tdot'
      var tt = document.createElement('span')
      tt.textContent = result.timeSummary.message
      timeBanner.appendChild(dot)
      timeBanner.appendChild(tt)
    }

    // signature pane
    sigB64.textContent = result.signatureB64url || '(empty)'
    sigAlg.textContent = result.algorithm || 'no alg'
    show(sigPane, true)

    // diagnostics (e.g. alg none, unsupported alg) stay visible
    if (result.diagnostics && result.diagnostics.length) {
      show(diagEl, true)
      renderDiagnostics(diagEl, result.diagnostics)
    }
  }

  function claimRow(c) {
    var tr = document.createElement('tr')
    var nameTd = document.createElement('td')
    nameTd.className = 'cname'
    var code = document.createElement('code')
    code.textContent = c.name
    nameTd.appendChild(code)

    var valTd = document.createElement('td')
    valTd.className = 'cval'
    var valTxt = document.createElement('span')
    valTxt.className = 'mono'
    valTxt.textContent = typeof c.value === 'string' ? c.value : JSON.stringify(c.value)
    valTd.appendChild(valTxt)

    if (c.isTime) {
      var timeWrap = document.createElement('div')
      timeWrap.className = 'ctime'
      if (c.human) {
        var iso = document.createElement('span')
        iso.className = 'iso'
        iso.textContent = c.human
        timeWrap.appendChild(iso)
      }
      if (c.status) {
        var badge = document.createElement('span')
        badge.className = 'badge ' + toneClass(c.status.tone)
        badge.textContent = c.status.label
        timeWrap.appendChild(badge)
      }
      valTd.appendChild(timeWrap)
    }

    tr.appendChild(nameTd)
    tr.appendChild(valTd)
    return tr
  }

  function renderDiagnostics(container, diagnostics) {
    var h = document.createElement('h3')
    h.textContent = diagnostics.length === 1 ? '1 diagnostic' : diagnostics.length + ' diagnostics'
    container.appendChild(h)
    var ul = document.createElement('ul')
    diagnostics.forEach(function (d) {
      var li = document.createElement('li')
      var code = document.createElement('code')
      code.textContent = d.code
      li.appendChild(code)
      li.appendChild(document.createTextNode(' ' + d.message))
      ul.appendChild(li)
    })
    container.appendChild(ul)
  }

  // ------------------------------------------------------------------- verify
  async function runVerify() {
    if (!lastDecoded || !lastDecoded.ok) {
      verifyResult.className = 'vresult warn'
      verifyResult.textContent = 'Paste a valid token first.'
      return
    }
    var token = lastDecoded.token
    lastVerifyToken = token
    verifyResult.className = 'vresult pending'
    verifyResult.textContent = 'Verifying\u2026'
    var res = await JWTKit.verify(token, { key: keyEl.value })
    // Guard against a stale async result if the token changed meanwhile.
    if (lastDecoded.token !== lastVerifyToken) return
    verifyResult.className = 'vresult ' + (res.valid ? 'ok' : (res.attempted ? 'bad' : 'warn'))
    var strong = document.createElement('strong')
    strong.textContent = res.valid ? 'Signature valid' : (res.attempted ? 'Signature invalid' : 'Not verified')
    verifyResult.textContent = ''
    verifyResult.appendChild(strong)
    verifyResult.appendChild(document.createTextNode(' \u2014 ' + res.message))
  }

  // -------------------------------------------------------------------- wiring
  function run() {
    var result = JWTKit.decode(tokenEl.value)
    render(result)
    // If a previous verify result exists for a different token, clear it.
    verifyResult.textContent = ''
    verifyResult.className = 'vresult'
  }

  tokenEl.addEventListener('input', function () {
    run()
  })

  document.getElementById('sample').addEventListener('click', function () { loadExample() })

  document.getElementById('paste').addEventListener('click', async function () {
    try {
      var txt = await navigator.clipboard.readText()
      if (txt) { tokenEl.value = txt; run() }
    } catch (e) {
      verifyResult.className = 'vresult warn'
      // Put this hint in the token meta area instead of an alert.
      tokenMeta.textContent = 'Clipboard read blocked by the browser \u2014 paste with Ctrl/Cmd+V.'
    }
  })

  document.getElementById('clear').addEventListener('click', function () {
    tokenEl.value = ''
    keyEl.value = ''
    verifyResult.textContent = ''
    verifyResult.className = 'vresult'
    run()
    tokenEl.focus()
  })

  verifyBtn.addEventListener('click', runVerify)

  // Copy buttons for header/payload JSON.
  document.querySelectorAll('button[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var which = btn.getAttribute('data-copy')
      var text = which === 'header' ? headerJson.textContent : payloadJson.textContent
      if (!text) return
      var done = function () {
        var old = btn.textContent
        btn.textContent = 'Copied'
        setTimeout(function () { btn.textContent = old }, 1200)
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, done)
      } else {
        done()
      }
    })
  })

  // Expose a tiny hook so automated checks can drive the page without
  // simulating keystrokes. It only touches the DOM and the pure engine.
  window.JWTKitUI = {
    setToken: function (text) { tokenEl.value = text; run(); return lastDecoded },
    setKey: function (text) { keyEl.value = text },
    getToken: function () { return tokenEl.value },
    getDecoded: function () { return lastDecoded },
    verify: async function () { await runVerify(); return verifyResult.textContent },
    loadExample: loadExample,
    getVerifyText: function () { return verifyResult.textContent }
  }

  // Initial empty render.
  render(JWTKit.decode(''))
})()
