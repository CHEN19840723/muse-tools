/*!
 * Cronline — cron expression explainer + next-run scheduler.
 * core.js — the engine. Zero dependencies. Runs in Node and the browser.
 *
 * Standard 5-field cron:
 *   minute hour day-of-month month day-of-week
 * plus 6-field "seconds first" (Quartz-style) is accepted for display.
 *
 * Supported syntax per field:
 *   *      any
 *   ?      any (no specific value; day fields)
 *   N      exact value (names allowed in month/day: jan..dec, sun..sat)
 *   A-B    inclusive range (names allowed as endpoints)
 *   *\/N   every N starting at the field min
 *   A-B/S  range with step
 *   A/S    from A to field max with step
 *   lists  comma separated combos of the above
 *
 * Macros: @yearly @annually @monthly @weekly @daily @midnight @hourly
 *
 * Day-of-month / day-of-week follow the classic Vixie rule: when BOTH fields
 * are restricted (neither is a bare '*'), a day matches if EITHER matches.
 *
 * Not supported (rejected loudly, never silently mis-parsed):
 *   L, W, #, H (Quartz/Jenkins extensions), 7-field year crons, @every.
 *
 * Schedules are computed as wall-clock time. The high-level `schedule()` helper
 * shifts a fixed UTC offset in and out so results are exact for UTC and for any
 * fixed offset (no DST). See core notes at the bottom of this file.
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  if (root) root.Cronline = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const VERSION = '1.0.0'
  const MINUTE = 60 * 1000

  class CronlineError extends Error {
    constructor (reason, message, where) {
      super(message)
      this.name = 'CronlineError'
      this.reason = reason
      this.where = where // { field, token } when available
    }
  }
  const fail = (reason, message, where) => { throw new CronlineError(reason, message, where) }

  // ---------------------------------------------------------------------------
  // Field metadata
  // ---------------------------------------------------------------------------
  const MONTH_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
  const DOW_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }

  // min/max/aliases per standard position. DOW accepts 0-7 where 7 == Sunday.
  const FIELD_SPECS = [
    { key: 'minute', label: 'Minute', min: 0, max: 59, names: null },
    { key: 'hour', label: 'Hour', min: 0, max: 23, names: null },
    { key: 'dayOfMonth', label: 'Day of month', min: 1, max: 31, names: null },
    { key: 'month', label: 'Month', min: 1, max: 12, names: MONTH_NAMES },
    { key: 'dayOfWeek', label: 'Day of week', min: 0, max: 7, names: DOW_NAMES }
  ]
  const SECOND_SPEC = { key: 'second', label: 'Second', min: 0, max: 59, names: null }

  const MACROS = {
    '@yearly': '0 0 1 1 *',
    '@annually': '0 0 1 1 *',
    '@monthly': '0 0 1 * *',
    '@weekly': '0 0 * * 0',
    '@daily': '0 0 * * *',
    '@midnight': '0 0 * * *',
    '@hourly': '0 * * * *'
  }

  const UNSAFE_TOKENS = /[lwh#]/i // L, W, H, # (Quartz/Jenkins) — reject, don't guess

  // ---------------------------------------------------------------------------
  // Low-level field parsing
  // ---------------------------------------------------------------------------
  function parseSingle (token, spec, fieldName) {
    const t = token.toLowerCase()
    if (spec.names && Object.prototype.hasOwnProperty.call(spec.names, t)) {
      return spec.names[t]
    }
    if (!/^\d+$/.test(t)) {
      fail('field', `"${token}" is not a number${spec.names ? ' or known name' : ''} in the ${fieldName} field`, { field: fieldName, token })
    }
    const n = parseInt(t, 10)
    if (n < spec.min || n > spec.max) {
      fail('field', `${n} is out of range ${spec.min}-${spec.max} in the ${fieldName} field`, { field: fieldName, token })
    }
    return n
  }

  function parseField (raw, spec) {
    const fieldName = spec.label.toLowerCase()
    if (raw === '') fail('field', `empty ${fieldName} field`, { field: fieldName, token: '' })
    if (UNSAFE_TOKENS.test(raw)) {
      fail('unsupported', `unsupported token in the ${fieldName} field: "${raw}" (L/W/#/H are not standard cron)`, { field: fieldName, token: raw })
    }

    const isDayField = spec.key === 'dayOfMonth' || spec.key === 'dayOfWeek'
    const values = new Set()
    let star = false

    for (const part of raw.split(',')) {
      if (part === '') fail('field', `empty list item in the ${fieldName} field`, { field: fieldName, token: raw })

      let [base, stepStr] = part.split('/')
      if (part.split('/').length > 2) {
        fail('field', `too many "/" in the ${fieldName} field: "${part}"`, { field: fieldName, token: part })
      }

      let step = 1
      if (stepStr !== undefined) {
        if (!/^\d+$/.test(stepStr)) fail('field', `invalid step "${stepStr}" in the ${fieldName} field`, { field: fieldName, token: part })
        step = parseInt(stepStr, 10)
        if (step < 1) fail('field', `step must be >= 1 in the ${fieldName} field`, { field: fieldName, token: part })
      }

      const isStarToken = base === '*' || base === '?'
      if (base === '?') {
        if (!isDayField) fail('field', `"?" is only valid in day-of-month or day-of-week`, { field: fieldName, token: part })
      }
      if (isStarToken) {
        if (stepStr === undefined) star = true
        for (let v = spec.min; v <= spec.max; v += step) values.add(v)
        continue
      }

      // Range or single
      if (base.includes('-')) {
        const segs = base.split('-')
        if (segs.length !== 2) fail('field', `bad range "${base}" in the ${fieldName} field`, { field: fieldName, token: part })
        const lo = parseSingle(segs[0], spec, fieldName)
        const hi = parseSingle(segs[1], spec, fieldName)
        if (lo > hi) fail('range', `range start ${lo} is greater than end ${hi} in the ${fieldName} field`, { field: fieldName, token: part })
        for (let v = lo; v <= hi; v += step) values.add(v)
      } else {
        const v = parseSingle(base, spec, fieldName)
        if (stepStr === undefined) {
          values.add(v)
        } else {
          // "A/S" == A..max step S
          for (let x = v; x <= spec.max; x += step) values.add(x)
        }
      }
    }

    if (spec.key === 'dayOfWeek') {
      // Normalise 7 -> 0 (both mean Sunday)
      if (values.has(7)) { values.delete(7); values.add(0) }
    }

    const arr = Array.from(values).sort((a, b) => a - b)
    if (arr.length === 0) fail('field', `"${raw}" matched no values in the ${fieldName} field`, { field: fieldName, token: raw })
    return { raw, values: arr, set: new Set(arr), star }
  }

  // ---------------------------------------------------------------------------
  // Compile a full expression
  // ---------------------------------------------------------------------------
  function compile (expression) {
    if (typeof expression !== 'string') fail('input', 'expression must be a string')
    let src = expression.trim()
    if (src === '') fail('input', 'expression is empty')

    let macro = null
    if (src.startsWith('@')) {
      const key = src.toLowerCase()
      if (!MACROS[key]) fail('unsupported', `unknown macro "${src}"`, { token: src })
      macro = key
      src = MACROS[key]
    }

    const tokens = src.split(/\s+/).filter(Boolean)
    let secondRaw = null
    let fieldTokens
    if (tokens.length === 5) {
      fieldTokens = tokens
    } else if (tokens.length === 6) {
      secondRaw = tokens[0]
      fieldTokens = tokens.slice(1)
    } else if (tokens.length === 1) {
      fail('field', `expected 5 fields, got 1 — "${tokens[0]}"`, { token: tokens[0] })
    } else {
      fail('field', `expected 5 fields (or 6 with seconds), got ${tokens.length}`, { token: src })
    }

    const fields = {}
    for (let i = 0; i < FIELD_SPECS.length; i++) {
      fields[FIELD_SPECS[i].key] = parseField(fieldTokens[i], FIELD_SPECS[i])
    }
    let second = null
    if (secondRaw !== null) second = parseField(secondRaw, SECOND_SPEC)

    const domRestricted = !fields.dayOfMonth.star
    const dowRestricted = !fields.dayOfWeek.star

    return {
      source: expression.trim(),
      macro,
      normalized: fieldTokens.join(' '),
      hasSeconds: secondRaw !== null,
      second,
      minute: fields.minute,
      hour: fields.hour,
      dayOfMonth: fields.dayOfMonth,
      month: fields.month,
      dayOfWeek: fields.dayOfWeek,
      domRestricted,
      dowRestricted
    }
  }

  // ---------------------------------------------------------------------------
  // Matching (wall-clock: uses UTC getters on the passed Date as wall clock)
  // ---------------------------------------------------------------------------
  function matchesDay (cron, date) {
    const dom = cron.dayOfMonth.set.has(date.getUTCDate())
    const dow = cron.dayOfWeek.set.has(date.getUTCDay())
    if (!cron.domRestricted && !cron.dowRestricted) return true
    if (cron.domRestricted && cron.dowRestricted) return dom || dow
    if (cron.domRestricted) return dom
    return dow
  }

  /** True if `date` (read as wall clock via UTC getters) is an exact fire time. */
  function matchesAt (cron, date) {
    if (!cron.month.set.has(date.getUTCMonth() + 1)) return false
    if (!cron.hour.set.has(date.getUTCHours())) return false
    if (!cron.minute.set.has(date.getUTCMinutes())) return false
    if (cron.hasSeconds && !cron.second.set.has(date.getUTCSeconds())) return false
    return matchesDay(cron, date)
  }

  // ---------------------------------------------------------------------------
  // Next runs (wall-clock). Returns strictly-after `from`.
  // ---------------------------------------------------------------------------
  const MAX_SCAN_DAYS = 366 * 31 + 2 // enough to find 8 Feb-29s across leap years

  function nextRuns (cron, from, count) {
    if (typeof count !== 'number' || count < 1) count = 1
    const fromMs = from.getTime()
    const out = []
    const hours = cron.hour.values
    const minutes = cron.minute.values
    const seconds = cron.hasSeconds ? cron.second.values : [0]

    // Start scanning at the calendar day of `from` (UTC = wall clock).
    const baseYear = from.getUTCFullYear()
    const baseMonth = from.getUTCMonth()
    const baseDay = from.getUTCDate()

    for (let offset = 0; offset <= MAX_SCAN_DAYS && out.length < count; offset++) {
      // Build the day robustly across month boundaries.
      const dayStart = new Date(Date.UTC(baseYear, baseMonth, baseDay + offset))
      const monthIdx = dayStart.getUTCMonth() + 1
      if (!cron.month.set.has(monthIdx)) continue
      if (!matchesDay(cron, dayStart)) continue

      const y = dayStart.getUTCFullYear(), mo = dayStart.getUTCMonth(), dd = dayStart.getUTCDate()
      for (let hi = 0; hi < hours.length; hi++) {
        const h = hours[hi]
        for (let mi = 0; mi < minutes.length; mi++) {
          const m = minutes[mi]
          for (let si = 0; si < seconds.length; si++) {
            const s = seconds[si]
            const candMs = Date.UTC(y, mo, dd, h, m, s, 0)
            if (candMs > fromMs) {
              out.push(new Date(candMs))
              if (out.length >= count) return out
            }
          }
        }
      }
    }
    return out
  }

  /**
   * Zone-aware schedule. zone = { mode: 'utc' } or { mode: 'offset', minutes }.
   * For 'offset', wall clock = UTC + minutes; we shift in, compute, shift out.
   * Returns real UTC instants (Date objects whose getUTC* are true UTC).
   */
  function schedule (cron, from, count, zone) {
    const z = zone || { mode: 'utc' }
    if (z.mode === 'utc' || !z.minutes) {
      return nextRuns(cron, from, count)
    }
    const shift = z.minutes * MINUTE
    const wallFrom = new Date(from.getTime() + shift)
    const wallNext = nextRuns(cron, wallFrom, count)
    return wallNext.map(d => new Date(d.getTime() - shift))
  }

  // ---------------------------------------------------------------------------
  // Human description
  // ---------------------------------------------------------------------------
  const MONTH_LABELS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  const DOW_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

  const pad = n => String(n).padStart(2, '0')

  function isFullRange (field, min, max) {
    if (field.values.length !== max - min + 1) return false
    return field.values[0] === min && field.values[field.values.length - 1] === max
  }
  function isEveryN (field, min, max, n) {
    const expected = []
    for (let v = min; v <= max; v += n) expected.push(v)
    if (expected.length !== field.values.length) return false
    return expected.every((v, i) => v === field.values[i])
  }
  function joinList (arr) {
    if (arr.length === 1) return String(arr[0])
    if (arr.length === 2) return `${arr[0]} and ${arr[1]}`
    return `${arr.slice(0, -1).join(', ')} and ${arr[arr.length - 1]}`
  }
  function compressRanges (nums) {
    // Turn [1,2,3,5,6] into "1-3, 5-6"; otherwise comma list.
    const parts = []
    let i = 0
    while (i < nums.length) {
      let j = i
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++
      if (j - i >= 2) parts.push(nums[i] + '-' + nums[j])
      else for (let k = i; k <= j; k++) parts.push(String(nums[k]))
      i = j + 1
    }
    return parts.join(', ')
  }

  function describeTime (cron) {
    const mins = cron.minute
    const hrs = cron.hour
    const minFull = isFullRange(mins, 0, 59)
    const hrFull = isFullRange(hrs, 0, 23)

    if (minFull && hrFull) return 'Every minute'
    if (minFull && isEveryN(hrs, 0, 23, 1) === false && hrs.values.length === 0) return 'Every minute' // unreachable guard

    if (hrFull && !minFull) {
      if (isEveryN(mins, 0, 59, 15)) return 'Every 15 minutes'
      if (isEveryN(mins, 0, 59, 30)) return 'Every 30 minutes'
      if (isEveryN(mins, 0, 59, 10)) return 'Every 10 minutes'
      if (isEveryN(mins, 0, 59, 5)) return 'Every 5 minutes'
      if (isEveryN(mins, 0, 59, 20)) return 'Every 20 minutes'
      if (mins.values.length === 1) return `Every hour at minute ${mins.values[0]}`
      return `Every hour at minute ${joinList(mins.values)}`
    }
    if (!minFull && !hrFull) {
      // Stepped minutes inside a restricted hour window, e.g. */15 9-17
      const step = [2, 3, 4, 5, 6, 10, 12, 15, 20, 30].find(n => isEveryN(mins, 0, 59, n))
      if (step && step > 1) {
        return `Every ${step} minutes during hours ${compressRanges(hrs.values)}`
      }
    }
    if (minFull && !hrFull) {
      return `Every minute of ${isEveryN(hrs, 0, 23, 2) ? 'every 2 hours' : 'hours ' + joinList(hrs.values)}`
    }

    // Specific hour(s)+minute(s): build HH:MM list
    const times = []
    for (const h of hrs.values) {
      for (const m of mins.values) times.push(`${pad(h)}:${pad(m)}`)
    }
    if (times.length <= 8) return 'At ' + joinList(times)
    return `At ${times.length} times of day (${times[0]} … ${times[times.length - 1]})`
  }

  function describeDay (cron) {
    const domFull = isFullRange(cron.dayOfMonth, 1, 31)
    const dowFull = isFullRange(cron.dayOfWeek, 0, 6)
    if (domFull && dowFull) return ''

    // Day-of-week as day names (exclude if effectively full after Sunday normalisation)
    const dowSet = cron.dayOfWeek.values.slice().sort((a, b) => a - b)
    const dowNames = dowSet.map(d => DOW_LABELS[d])

    if (!dowFull && domFull) {
      if (dowNames.length === 7) return ''
      // consecutive weekdays?
      const isConsecutive = dowSet.length >= 3 && dowSet.every((v, i) => i === 0 || v === dowSet[i - 1] + 1)
      if (dowSet.length === 5 && dowSet[0] === 1 && dowSet[4] === 5) return ', Monday through Friday'
      if (dowSet.length === 2 && dowSet[0] === 0 && dowSet[1] === 6) return ', on weekends'
      if (isConsecutive) return `, ${DOW_LABELS[dowSet[0]]} through ${DOW_LABELS[dowSet[dowSet.length - 1]]}`
      return ', on ' + joinList(dowNames)
    }

    if (domFull && !dowFull) {
      return ', on ' + joinList(dowNames)
    }

    // Both restricted: OR semantics — spell it out
    const domStr = 'day ' + compressRanges(cron.dayOfMonth.values) + ' of the month'
    const dowStr = joinList(dowNames)
    return `, on ${domStr} OR on ${dowStr}`
  }

  function describeMonth (cron) {
    if (isFullRange(cron.month, 1, 12)) return ''
    const names = cron.month.values.map(m => MONTH_LABELS[m - 1])
    return ' in ' + joinList(names)
  }

  function describe (cron) {
    if (typeof cron === 'string') cron = compile(cron)
    const time = describeTime(cron)
    const day = describeDay(cron)
    const month = describeMonth(cron)
    let text = time + day + month
    if (cron.macro) text = `${cron.macro}   (${text})`
    if (cron.hasSeconds) text = `At second ${cron.second.values.join(',')} — ${text}`
    return text
  }

  // ---------------------------------------------------------------------------
  // Field breakdown for the UI (resolved values)
  // ---------------------------------------------------------------------------
  function resolvedFields (cron) {
    const rows = []
    const push = (spec, field) => {
      rows.push({
        key: spec.key,
        label: spec.label,
        raw: field.raw,
        count: field.values.length,
        values: field.values.slice(),
        star: field.star
      })
    }
    if (cron.hasSeconds) push(SECOND_SPEC, cron.second)
    push(FIELD_SPECS[0], cron.minute)
    push(FIELD_SPECS[1], cron.hour)
    push(FIELD_SPECS[2], cron.dayOfMonth)
    push(FIELD_SPECS[3], cron.month)
    push(FIELD_SPECS[4], cron.dayOfWeek)
    return rows
  }

  const api = {
    VERSION,
    CronlineError,
    FIELD_SPECS,
    MACROS,
    compile,
    matchesAt,
    matchesDay,
    nextRuns,
    schedule,
    describe,
    resolvedFields,
    // convenience
    valid: expr => { try { compile(expr); return true } catch (e) { return false } },
    validate: expr => { try { compile(expr); return { valid: true } } catch (e) { return { valid: false, reason: e.reason, message: e.message, where: e.where } } }
  }
  return api
})
