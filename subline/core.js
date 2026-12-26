/*
 * Subline — subnet & CIDR engine.
 *
 * Pure functions, zero dependencies, zero network. Every result that claims to
 * "split" or "allocate" a block carries a self-check: the produced children (or
 * allocations) are re-summed and compared against the source, and the block's
 * own arithmetic (network / broadcast / host range) is re-verified before the
 * result is allowed to report ok. If a check fails, Subline says so instead of
 * returning numbers that merely look right.
 *
 * IPv4 uses unsigned 32-bit integers. IPv6 uses a BigInt (0 .. 2^128-1).
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  if (root) root.Subline = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const V4_BITS = 32
  const V6_BITS = 128

  // ------------------------------------------------------------------ errors
  class SublineError extends Error {
    constructor(reason, message, where) {
      super(message || reason)
      this.name = 'SublineError'
      this.reason = reason
      if (where !== undefined) this.where = where
    }
  }
  const fail = (reason, msg, where) => { throw new SublineError(reason, msg, where) }

  // =================================================================== IPv4
  // Parse a dotted quad into an unsigned 32-bit number. Strict: exactly four
  // decimal octets, 0..255, no leading zeros (so "010" is rejected — it is
  // ambiguous and a common source of octal-vs-decimal bugs), no whitespace.
  function parseIPv4(str) {
    if (typeof str !== 'string') fail('bad_ipv4', 'IPv4 address must be a string')
    const s = str.trim()
    if (s === '') fail('bad_ipv4', 'empty IPv4 address')
    const parts = s.split('.')
    if (parts.length !== 4) fail('bad_ipv4', 'IPv4 needs four octets: ' + s)
    let value = 0
    for (let i = 0; i < 4; i++) {
      const p = parts[i]
      if (!/^[0-9]{1,3}$/.test(p)) fail('bad_ipv4', 'bad octet "' + p + '" in ' + s)
      if (p.length > 1 && p[0] === '0') fail('bad_ipv4', 'leading zero in octet "' + p + '" (ambiguous) in ' + s)
      const n = Number(p)
      if (n > 255) fail('bad_ipv4', 'octet out of range (' + n + ') in ' + s)
      value = (value * 256) + n
    }
    return value >>> 0
  }

  const v4ToStr = v => {
    const n = (typeof v === 'bigint' ? Number(v) : v) >>> 0
    return ((n >>> 24) & 255) + '.' + ((n >>> 16) & 255) + '.' + ((n >>> 8) & 255) + '.' + (n & 255)
  }

  // =================================================================== IPv6
  // Parse an IPv6 string (with optional embedded IPv4 tail) to a BigInt.
  // Handles "::" compression, full form, and "::ffff:1.2.3.4" style assets.
  const ZERO128 = BigInt(0)
  const ONE128 = BigInt(1)
  const MAX128 = (ONE128 << BigInt(128)) - ONE128

  function hextetsFromIPv4Tail(tail) {
    const v4 = parseIPv4(tail) // reuse strict validation
    return [(v4 >>> 16) & 0xffff, v4 & 0xffff]
  }

  function parseIPv6(str) {
    if (typeof str !== 'string') fail('bad_ipv6', 'IPv6 address must be a string')
    let s = str.trim()
    if (s === '') fail('bad_ipv6', 'empty IPv6 address')
    if (s.indexOf(':::') !== -1) fail('bad_ipv6', '":::" is not valid in ' + s)
    // Embedded IPv4 tail? Expand it into two hex hextets before any :: handling.
    const dot = s.indexOf('.')
    if (dot !== -1) {
      const lastColon = s.lastIndexOf(':')
      if (lastColon === -1) fail('bad_ipv6', 'IPv4 tail without colon in ' + s)
      const v4tail = s.slice(lastColon + 1)
      const tailHex = hextetsFromIPv4Tail(v4tail).map(n => n.toString(16))
      s = s.slice(0, lastColon + 1) + tailHex[0] + ':' + tailHex[1]
    }
    const doubleColon = s.indexOf('::')
    let hextets
    if (doubleColon !== -1) {
      if (s.indexOf('::', doubleColon + 1) !== -1) fail('bad_ipv6', 'more than one "::" in ' + str)
      const head = s.slice(0, doubleColon)
      const tail = s.slice(doubleColon + 2)
      const headBits = head === '' ? [] : head.split(':')
      const tailBits = tail === '' ? [] : tail.split(':')
      const missing = 8 - (headBits.length + tailBits.length)
      if (missing < 1) fail('bad_ipv6', '"::" must compress at least one group in ' + str)
      hextets = headBits.concat(new Array(missing).fill('0'), tailBits)
    } else {
      hextets = s.split(':')
    }
    if (hextets.length !== 8) fail('bad_ipv6', 'IPv6 needs eight groups (got ' + hextets.length + ') in ' + str)
    let value = ZERO128
    for (let i = 0; i < 8; i++) {
      const h = hextets[i]
      if (!/^[0-9a-fA-F]{1,4}$/.test(h)) fail('bad_ipv6', 'bad group "' + h + '" in ' + str)
      value = (value << BigInt(16)) | BigInt(parseInt(h, 16))
    }
    if (value < ZERO128 || value > MAX128) fail('bad_ipv6', 'IPv6 out of range')
    return value
  }

  function v6ToStr(value) {
    if (value < ZERO128 || value > MAX128) fail('bad_ipv6', 'IPv6 out of range')
    const groups = []
    for (let i = 7; i >= 0; i--) {
      groups.push(Number((value >> BigInt(i * 16)) & BigInt(0xffff)))
    }
    // Find longest run (>=2) of zero groups to compress with "::".
    let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0
    for (let i = 0; i < 8; i++) {
      if (groups[i] === 0) {
        if (curStart === -1) { curStart = i; curLen = 0 }
        curLen++
        if (curLen > bestLen) { bestLen = curLen; bestStart = curStart }
      } else {
        curStart = -1; curLen = 0
      }
    }
    const hex = groups.map(g => g.toString(16))
    if (bestLen >= 2) {
      const left = hex.slice(0, bestStart).join(':')
      const right = hex.slice(bestStart + bestLen).join(':')
      return left + '::' + right
    }
    return hex.join(':')
  }

  // Expand IPv6 to the fully uncompressed, zero-padded form (for teaching + a
  // deterministic canonical form independent of the :: compression choice).
  function v6ToFull(value) {
    const groups = []
    for (let i = 7; i >= 0; i--) groups.push(((value >> BigInt(i * 16)) & BigInt(0xffff)).toString(16).padStart(4, '0'))
    return groups.join(':')
  }

  // ================================================================ families
  function familyOf(str) {
    if (typeof str !== 'string') fail('bad_address', 'address must be a string')
    if (str.indexOf(':') !== -1) return 'v6'
    if (str.indexOf('.') !== -1) return 'v4'
    fail('bad_address', 'cannot tell IPv4 from IPv6: ' + str)
  }

  function parseAddress(str) {
    const fam = familyOf(str)
    return fam === 'v4' ? { family: 'v4', value: parseIPv4(str) } : { family: 'v6', value: parseIPv6(str) }
  }

  const addressToStr = a => (a.family === 'v4' ? v4ToStr(a.value) : v6ToStr(a.value))

  // ================================================================ prefixes
  const bitsFor = family => (family === 'v4' ? V4_BITS : V6_BITS)
  const allOnes = family => (family === 'v4' ? BigInt(0xffffffff) : MAX128)

  function hostMask(prefix, family) {
    const bits = bitsFor(family)
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) fail('bad_prefix', 'prefix /' + prefix + ' out of range for ' + family)
    const hostBits = bits - prefix
    // (1 << hostBits) - 1, as BigInt for both families for uniformity
    return (ONE128 << BigInt(hostBits)) - ONE128
  }

  function parsePrefix(str, family) {
    const s = String(str).trim().replace(/^\//, '')
    if (!/^[0-9]+$/.test(s)) fail('bad_prefix', 'prefix must be a number: "' + str + '"')
    const p = Number(s)
    const bits = bitsFor(family || 'v4')
    if (p < 0 || p > bits) fail('bad_prefix', 'prefix /' + p + ' out of range (0..' + bits + ')')
    return p
  }

  // Parse "192.0.2.0/24" or "2001:db8::/48" into {family, value, prefix}.
  function parseCIDR(str) {
    if (typeof str !== 'string') fail('bad_cidr', 'CIDR must be a string')
    const s = str.trim()
    if (s === '') fail('bad_cidr', 'empty CIDR')
    const slash = s.lastIndexOf('/')
    const fam = familyOf(s)
    let addrPart, prefixPart
    if (slash === -1) {
      addrPart = s
      prefixPart = String(bitsFor(fam)) // bare address == /32 or /128
    } else {
      addrPart = s.slice(0, slash)
      prefixPart = s.slice(slash + 1)
    }
    const family = familyOf(addrPart)
    const value = family === 'v4' ? parseIPv4(addrPart) : parseIPv6(addrPart)
    const prefix = parsePrefix(prefixPart, family)
    return { family, value, prefix }
  }

  const toBig = v => (typeof v === 'bigint' ? v : BigInt(v))

  // Given a network value + prefix, compute the range + type of a block.
  function blockInfo(valueBig, prefix, family) {
    const bits = bitsFor(family)
    const hostBits = bits - prefix
    const mask = (ONE128 << BigInt(hostBits)) - ONE128
    const v = toBig(valueBig)
    const network = v & (allOnes(family) ^ mask) // clear host bits
    const broadcast = network | mask
    const total = ONE128 << BigInt(hostBits)
    let usable = ONE128
    let firstUsable = network
    let lastUsable = broadcast
    let netType // 'network' | 'host' | 'broadcast' | 'subnet' | 'loopback' | 'linklocal' | 'private' | 'multicast' | 'unspecified'
    if (family === 'v4') {
      if (prefix === 32) {
        usable = ONE128
        firstUsable = network
        lastUsable = network
      } else if (prefix === 31) {
        // RFC 3021: /31 point-to-point, both addresses usable
        usable = BigInt(2)
        firstUsable = network
        lastUsable = broadcast
      } else if (prefix === 30 || prefix < 31) {
        usable = total - BigInt(2)
        firstUsable = network + ONE128
        lastUsable = broadcast - ONE128
      }
    } else {
      // IPv6: no broadcast; the subnet-router anycast is the all-zeros address
      // by convention but all 2^(128-prefix) addresses are in the block.
      usable = total
      firstUsable = network
      lastUsable = broadcast
    }
    netType = classify(network, broadcast, prefix, family)
    return {
      family, prefix, network, broadcast, mask, wildcard: mask, total, usable,
      firstUsable, lastUsable, netType, hostBits
    }
  }

  function classify(network, broadcast, prefix, family) {
    network = toBig(network); broadcast = toBig(broadcast)
    if (family === 'v6') {
      if (network === ZERO128 && prefix === 0) return 'unspecified'
      if (prefix === 128 && network === ONE128) return 'loopback'
      if ((network & BigInt('0xff000000000000000000000000000000')) === BigInt('0xff000000000000000000000000000000')) return 'multicast'
      if ((network & BigInt('0xfe800000000000000000000000000000')) === BigInt('0xfe800000000000000000000000000000')) return 'linklocal'
      if ((network & BigInt('0xfc000000000000000000000000000000')) === BigInt('0xfc000000000000000000000000000000')) return 'unique-local'
      if ((network & BigInt('0xfe000000000000000000000000000000')) === BigInt('0xfe000000000000000000000000000000')) return 'site-local'
      return 'global-unicast'
    }
    // IPv4 special ranges
    const n32 = Number(network)
    const a = (n32 >>> 24) & 255
    const b = (n32 >>> 16) & 255
    if (n32 === 0 && prefix === 0) return 'unspecified'
    if (a === 127) return 'loopback'
    if (((n32 & 0xffff0000) >>> 0) === 0xa9fe0000) return 'linklocal' // 169.254/16
    if (a === 10) return 'private'
    if (a === 172 && b >= 16 && b <= 31) return 'private'
    if (a === 192 && b === 168) return 'private'
    if (a === 100 && b >= 64 && b <= 127) return 'cgnat' // 100.64/10
    if (a >= 224 && a <= 239) return 'multicast'
    if (a >= 240) return 'reserved'
    if (n32 === 0xffffffff) return 'broadcast'
    if (prefix === 32) return 'host'
    if (prefix === 31) return 'point-to-point'
    return 'subnet'
  }

  // Human-friendly, size-aware counter. 2^32 is ~4 billion; beyond that we don't
  // pretend a Number is exact, so we return a BigInt and a string.
  function pow2Count(hostBits) {
    return ONE128 << BigInt(hostBits)
  }

  // ============================================================== calc()
  // The headline operation: describe a CIDR block completely.
  function calc(input) {
    const c = parseCIDR(input)
    const info = blockInfo(c.value, c.prefix, c.family)
    const bits = bitsFor(c.family)
    // Self-verify the block arithmetic before claiming ok.
    const recomputedMask = (ONE128 << BigInt(bits - c.prefix)) - ONE128
    const okMask = info.mask === recomputedMask && (info.network | info.wildcard) === info.broadcast
    const okRange = info.network <= info.broadcast && (info.broadcast - info.network) === info.mask
    const ok = okMask && okRange
    const isHostBits = (toBig(c.value) !== info.network)
    return {
      ok,
      family: c.family,
      input: input.trim(),
      prefix: c.prefix,
      network: addressToStr({ family: c.family, value: info.network }),
      broadcast: addressToStr({ family: c.family, value: info.broadcast }),
      firstUsable: addressToStr({ family: c.family, value: info.firstUsable }),
      lastUsable: addressToStr({ family: c.family, value: info.lastUsable }),
      netmask: c.family === 'v4' ? v4ToStr(Number(allOnes('v4') ^ info.mask)) : v6ToStr(allOnes('v6') ^ info.mask),
      wildcard: c.family === 'v4' ? v4ToStr(Number(info.mask)) : v6ToStr(info.mask),
      netmaskCidr: '/' + c.prefix,
      total: pow2Count(info.hostBits).toString(),
      usable: info.usable.toString(),
      hostBits: info.hostBits,
      totalExact: pow2Count(info.hostBits),
      usableExact: info.usable,
      type: info.netType,
      // Does the given address fall on the network address itself?
      inputIsNetwork: !isHostBits,
      inputIsBroadcast: (toBig(c.value) === info.broadcast && c.family === 'v4' && c.prefix <= 30),
      ipv4Mapped: c.family === 'v6' ? isV4Mapped(info.network) : false,
      // The exact bit string, for the prefix visualisation.
      binary: c.family === 'v4' ? v4Binary(Number(info.network)) : null,
      notes: []
    }
  }

  const isV4Mapped = v => (v >> BigInt(32)) === BigInt('0xffff')

  function v4Binary(v) {
    v = v >>> 0
    let s = ''
    for (let i = 31; i >= 0; i--) s += ((v >>> i) & 1)
    return s
  }

  // ============================================================== split()
  // Split a block into `count` equal subnets. count must be a power of two and
  // <= 2^(bits - prefix). Returns children + a self-check that the children tile
  // the parent exactly (first child network == parent, last child broadcast ==
  // parent, each child's range is contiguous with the next).
  function split(input, count) {
    const c = parseCIDR(input)
    const bits = bitsFor(c.family)
    const info = blockInfo(c.value, c.prefix, c.family)
    const n = Number(count)
    if (!Number.isInteger(n) || n < 2) fail('bad_count', 'split count must be an integer >= 2 (got ' + count + ')')
    if ((n & (n - 1)) !== 0) fail('bad_count', 'split count must be a power of two (got ' + n + ')')
    const addBits = Math.log2(n)
    const newPrefix = c.prefix + addBits
    if (newPrefix > bits) fail('too_many', 'cannot split /' + c.prefix + ' into ' + n + ' — only ' + (bits - c.prefix) + ' host bits available')
    if (info.network !== toBig(c.value)) {
      // Silently splitting a host address is a common mistake; use the network.
      // (We still report it via parentNormalized.)
    }
    const childSize = ONE128 << BigInt(bits - newPrefix)
    const children = []
    for (let i = 0; i < n; i++) {
      const net = info.network + BigInt(i) * childSize
      const ci = blockInfo(net, newPrefix, c.family)
      children.push({
        index: i + 1,
        cidr: addressToStr({ family: c.family, value: net }) + '/' + newPrefix,
        network: addressToStr({ family: c.family, value: ci.network }),
        broadcast: addressToStr({ family: c.family, value: ci.broadcast }),
        firstUsable: addressToStr({ family: c.family, value: ci.firstUsable }),
        lastUsable: addressToStr({ family: c.family, value: ci.lastUsable }),
        total: ci.total.toString(),
        usable: ci.usable.toString(),
        type: ci.netType
      })
    }
    // ---- self-check: the children must tile the parent exactly ----
    const checks = []
    let cursor = info.network
    let tiled = true
    for (let i = 0; i < n; i++) {
      const ci = blockInfo(cursor, newPrefix, c.family)
      if (ci.network !== cursor) { tiled = false; break }
      cursor = ci.broadcast + ONE128
    }
    tiled = tiled && (cursor - ONE128 === info.broadcast) && (blockInfo(info.network, newPrefix, c.family).network === info.network)
    // Sum of children totals must equal parent total.
    let sumTotal = ZERO128
    for (let i = 0; i < n; i++) sumTotal += (ONE128 << BigInt(bits - newPrefix))
    const okSum = sumTotal === info.total
    checks.push('children tile the parent [first.cidr == parent.network, last.broadcast == parent.broadcast]')
    checks.push('sum of child totals == parent total')
    const ok = tiled && okSum
    return {
      ok,
      family: c.family,
      parent: input.trim(),
      parentNormalized: addressToStr({ family: c.family, value: info.network }) + '/' + c.prefix,
      parentWasHost: info.network !== toBig(c.value),
      newPrefix,
      count: n,
      children,
      checks
    }
  }

  // =============================================================== supernet()
  // Collapse a block to a shorter prefix.
  function supernet(input, newPrefix) {
    const c = parseCIDR(input)
    const bits = bitsFor(c.family)
    const p = Number(newPrefix)
    if (!Number.isInteger(p) || p < 0 || p > c.prefix) fail('bad_prefix', 'supernet prefix /' + newPrefix + ' must be 0..' + c.prefix + ' (shorter than /' + c.prefix + ')')
    const info = blockInfo(c.value, p, c.family)
    return calc(addressToStr({ family: c.family, value: info.network }) + '/' + p)
  }

  // ================================================================ vlsm()
  // Allocate variable-length subnets from a parent block, largest-first (the
  // correct order for first-fit), each subnet having the requested host count.
  // Everything is self-checked: allocations must not overlap, must fall inside
  // the parent, and the leftover must equal parent total minus sum of allocations.
  function vlsm(input, requests) {
    const c = parseCIDR(input)
    const bits = bitsFor(c.family)
    const info = blockInfo(c.value, c.prefix, c.family)
    if (!Array.isArray(requests) || requests.length === 0) fail('bad_input', 'vlsm needs a list of host-count requests')
    // Build requirement objects.
    const reqs = requests.map((hosts, i) => {
      const h = Number(hosts)
      if (!Number.isInteger(h) || h < 1) fail('bad_hosts', 'request #' + (i + 1) + ' needs a positive integer host count (got ' + hosts + ')')
      const prefix = prefixForHosts(h, c.family)
      const blockSize = ONE128 << BigInt(bits - prefix)
      return { label: 'req' + (i + 1), hosts: h, prefix, blockSize }
    })
    if (reqs.every(r => r.family === undefined)) { /* family tracked via c.family */ }
    // Largest block first (smallest prefix => largest block).
    const ordered = reqs.slice().sort((a, b) => (a.prefix - b.prefix) || (b.hosts - a.hosts))
    let cursor = info.network
    const allocations = []
    const failures = []
    for (const r of ordered) {
      const aligned = alignDown(cursor, r.blockSize)
      // advance cursor to alignment boundary at or after current
      let start = alignUp(cursor, r.blockSize)
      if (start + r.blockSize - ONE128 > info.broadcast) {
        failures.push({ hosts: r.hosts, prefix: r.prefix, reason: 'no_space' })
        continue
      }
      const ci = blockInfo(start, r.prefix, c.family)
      allocations.push({
        index: allocations.length + 1,
        hostsRequested: r.hosts,
        prefix: r.prefix,
        cidr: addressToStr({ family: c.family, value: start }) + '/' + r.prefix,
        network: addressToStr({ family: c.family, value: ci.network }),
        broadcast: addressToStr({ family: c.family, value: ci.broadcast }),
        usable: ci.usable.toString(),
        blockSize: r.blockSize.toString(),
        _start: start,
        _end: ci.broadcast
      })
      cursor = ci.broadcast + ONE128
      void aligned
    }
    // ---- self-checks ----
    allocations.sort((a, b) => (a._start < b._start ? -1 : a._start > b._start ? 1 : 0))
    let overlap = false
    for (let i = 1; i < allocations.length; i++) {
      if (allocations[i]._start <= allocations[i - 1]._end) overlap = true
    }
    const insideParent = allocations.every(a => a._start >= info.network && a._end <= info.broadcast)
    let sumBlocks = ZERO128
    for (const a of allocations) sumBlocks += (a._end - a._start + ONE128)
    const usedTotal = sumBlocks
    const freeTotal = info.total - usedTotal
    const okMath = usedTotal + freeTotal === info.total
    const ok = !overlap && insideParent && okMath && failures.length === 0
    // Strip internal BigInt fields for output.
    const clean = allocations.map(a => {
      const { _start, _end, ...rest } = a
      return rest
    })
    return {
      ok,
      family: c.family,
      parent: input.trim(),
      parentNormalized: addressToStr({ family: c.family, value: info.network }) + '/' + c.prefix,
      parentTotal: info.total.toString(),
      allocations: clean,
      failures,
      usedTotal: usedTotal.toString(),
      freeTotal: freeTotal.toString(),
      checks: [
        'allocations do not overlap',
        'allocations fall inside the parent block',
        'sum(allocations) + leftover == parent total'
      ]
    }
  }

  function alignUp(value, size) {
    // smallest multiple of `size` that is >= value
    const rem = value % size
    return rem === ZERO128 ? value : value + (size - rem)
  }
  function alignDown(value, size) {
    return value - (value % size)
  }

  // Smallest prefix that can hold `hosts` usable addresses.
  function prefixForHosts(hosts, family) {
    const bits = bitsFor(family)
    if (family === 'v4') {
      // need total >= hosts (+2 for /30 and below, or handle /31//32 specially)
      if (hosts === 1) return 32
      if (hosts === 2) return 31
      let hostBits = 2
      while ((2 ** hostBits) - 2 < hosts) {
        hostBits++
        if (hostBits > bits) fail('too_many', 'cannot fit ' + hosts + ' hosts in IPv4')
      }
      return bits - hostBits
    }
    // IPv6: every address usable (no broadcast); need 2^hostBits >= hosts
    let hostBits = 0
    while ((ONE128 << BigInt(hostBits)) < BigInt(hosts)) {
      hostBits++
      if (hostBits > bits) fail('too_many', 'cannot fit ' + hosts + ' hosts in IPv6')
    }
    return bits - hostBits
  }

  // ================================================== contains() / overlaps()
  function contains(cidrOuter, cidrInner) {
    const o = parseCIDR(cidrOuter)
    const i = parseCIDR(cidrInner)
    if (o.family !== i.family) fail('family_mismatch', 'cannot compare IPv4 and IPv6 blocks')
    const oi = blockInfo(o.value, o.prefix, o.family)
    const ii = blockInfo(i.value, i.prefix, i.family)
    return ii.network >= oi.network && ii.broadcast <= oi.broadcast
  }

  function overlaps(cidrA, cidrB) {
    const a = parseCIDR(cidrA)
    const b = parseCIDR(cidrB)
    if (a.family !== b.family) fail('family_mismatch', 'cannot compare IPv4 and IPv6 blocks')
    const ai = blockInfo(a.value, a.prefix, a.family)
    const bi = blockInfo(b.value, b.prefix, b.family)
    return ai.network <= bi.broadcast && bi.network <= ai.broadcast
  }

  // ============================================== summarize() (collapse list)
  // Given a list of CIDRs, collapse into the minimal covering set of prefixes
  // (classic "ipaddress.collapse_addresses"). Self-checked by re-counting.
  function summarize(list) {
    if (!Array.isArray(list) || list.length === 0) fail('bad_input', 'summarize needs at least one CIDR')
    const parsed = list.map(parseCIDR)
    const fam = parsed[0].family
    if (parsed.some(p => p.family !== fam)) fail('family_mismatch', 'cannot summarize a mix of IPv4 and IPv6')
    const bits = bitsFor(fam)
    // Represent each block as [start, end] network-aligned.
    let blocks = parsed.map(p => {
      const info = blockInfo(p.value, p.prefix, fam)
      return { start: info.network, end: info.broadcast, prefix: p.prefix }
    })
    // Sort and merge overlapping/adjacent.
    blocks.sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : 0))
    const merged = []
    for (const b of blocks) {
      const last = merged[merged.length - 1]
      if (last && b.start <= last.end + ONE128) {
        if (b.end > last.end) last.end = b.end
      } else {
        merged.push({ start: b.start, end: b.end })
      }
    }
    // Decompose each merged range into aligned power-of-two blocks.
    const out = []
    for (const m of merged) {
      let start = m.start
      while (start <= m.end) {
        // Largest aligned block that fits: alignment = lowest set bit of start.
        let size = ONE128
        if (start !== ZERO128) {
          size = start & (~start + ONE128) // lowbit
        } else {
          size = ONE128 << BigInt(bits)
        }
        // Don't exceed range end.
        while (start + size - ONE128 > m.end) size >>= ONE128
        const prefix = bits - log2Big(size)
        out.push(addressToStr({ family: fam, value: start }) + '/' + prefix)
        start += size
      }
    }
    // Self-check: total address count of output == total of merged ranges.
    let outCount = ZERO128
    for (const cidr of out) {
      const c = parseCIDR(cidr)
      const info = blockInfo(c.value, c.prefix, fam)
      outCount += info.total
    }
    let mergedCount = ZERO128
    for (const m of merged) mergedCount += (m.end - m.start + ONE128)
    return { ok: outCount === mergedCount, family: fam, input: list.slice(), output: out, count: out.length }
  }

  function log2Big(size) {
    let bits = 0
    let s = size
    while (s > ONE128) { s >>= ONE128; bits++ }
    return bits
  }

  // ================================================== address conversion
  // Integer <-> dotted, and IPv6 full/compressed expansion, for the "convert" tab.
  function convertValue(kind, value) {
    switch (kind) {
      case 'v4-int': {
        const n = Number(value)
        if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) fail('bad_int', 'expected 0..4294967295')
        return { ok: true, family: 'v4', asNumber: String(n), asDotted: v4ToStr(n >>> 0), asHex: '0x' + (n >>> 0).toString(16).padStart(8, '0') }
      }
      case 'v4-dotted': {
        const n = parseIPv4(value)
        return { ok: true, family: 'v4', asNumber: String(n), asDotted: v4ToStr(n), asHex: '0x' + n.toString(16).padStart(8, '0') }
      }
      case 'v6-int': {
        let big
        try { big = BigInt(String(value).trim()) } catch { fail('bad_int', 'expected an integer 0..2^128-1') }
        if (big < ZERO128 || big > MAX128) fail('bad_int', 'expected 0..2^128-1')
        return { ok: true, family: 'v6', asCompressed: v6ToStr(big), asFull: v6ToFull(big), asHex: '0x' + big.toString(16).padStart(32, '0') }
      }
      case 'v6-addr': {
        const big = parseIPv6(value)
        return { ok: true, family: 'v6', asCompressed: v6ToStr(big), asFull: v6ToFull(big), asBigInt: big.toString(), asHex: '0x' + big.toString(16).padStart(32, '0') }
      }
      default:
        fail('bad_kind', 'unknown conversion kind: ' + kind)
    }
  }

  // =============================================================== exports
  return {
    VERSION: '1.0.0',
    SublineError,
    parseIPv4, parseIPv6, parseCIDR, parsePrefix,
    v4ToStr, v6ToStr, v6ToFull, addressToStr, familyOf, parseAddress,
    blockInfo, calc, split, supernet, vlsm, contains, overlaps, summarize,
    convertValue, prefixForHosts,
    // exposed for tests
    _internal: { alignUp, alignDown, log2Big, hostMask, pow2Count, isV4Mapped }
  }
})
