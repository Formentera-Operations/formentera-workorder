// Shared helpers for the Well Test section (oil / gas / water daily rates, the
// date of the test, and the well's production status). Pure functions only — imported by client pages, API
// routes and the email templates.

export type WellTestValues = {
  oil: string
  gas: string
  water: string
  date: string
  // 'Operable' | 'Inoperable', or '' while nothing is picked.
  status: string
}

export const EMPTY_WELL_TEST: WellTestValues = { oil: '', gas: '', water: '', date: '', status: '' }

// Choices for the Well Production Status dropdown, in display order. The
// database CHECK constraint on Well_Production_Status lists the same values.
export const WELL_PRODUCTION_STATUSES = ['Operable', 'Inoperable'] as const
export type WellProductionStatus = typeof WELL_PRODUCTION_STATUSES[number]

// Anything that is not one of the two choices becomes null.
export function parseWellProductionStatus(v: unknown): WellProductionStatus | null {
  return (WELL_PRODUCTION_STATUSES as readonly unknown[]).includes(v) ? (v as WellProductionStatus) : null
}

// Response of GET /api/wells/[unitId]/well-test.
export type WellTestLookup = {
  found: boolean
  testDate: string | null
  oil: number | null
  gas: number | null
  water: number | null
}

export type WellTestSource = 'snowflake' | 'manual'

// What a user may type while editing a rate: digits with one optional decimal
// point. Looser than isValidRate so "12." is allowed mid-keystroke.
export function isRateInput(s: string): boolean {
  return s === '' || /^\d*\.?\d*$/.test(s)
}

// A finished rate: a non-negative number. Zero is valid (a well can make no gas).
export function isValidRate(s: string): boolean {
  return /^(\d+\.?\d*|\.\d+)$/.test(s.trim())
}

// Server-side sanitiser: anything that is not a non-negative finite number
// becomes null. Rounded to the 2 decimals the column stores.
export function parseRate(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).trim())
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100) / 100
}

// Accepts only a real YYYY-MM-DD calendar date; anything else becomes null.
export function parseDateOnly(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return m[0]
}

// A number from the database or Snowflake as the text shown in an input.
export function rateToInput(v: unknown): string {
  const n = parseRate(v)
  return n === null ? '' : String(n)
}

// Display helpers. A `date` column arrives as "YYYY-MM-DD"; format it by
// splitting the string so the browser's time zone can't shift it a day.
export function formatDateOnly(v: unknown): string {
  const iso = parseDateOnly(typeof v === 'string' ? v.slice(0, 10) : v)
  if (!iso) return '—'
  const [y, m, d] = iso.split('-')
  return `${m}/${d}/${y}`
}

export function formatRate(v: unknown): string {
  const n = parseRate(v)
  return n === null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

type WellTestRow = {
  Well_Test_Oil_Rate?: unknown
  Well_Test_Gas_Rate?: unknown
  Well_Test_Water_Rate?: unknown
  Well_Test_Date?: unknown
  Well_Production_Status?: unknown
}

// True when the ticket has anything to show in its Well Test section.
export function hasWellTest(r: WellTestRow | null | undefined): boolean {
  if (!r) return false
  return (
    parseRate(r.Well_Test_Oil_Rate) !== null ||
    parseRate(r.Well_Test_Gas_Rate) !== null ||
    parseRate(r.Well_Test_Water_Rate) !== null ||
    parseWellProductionStatus(r.Well_Production_Status) !== null
  )
}

// Label/value pairs in display order — one source for the ticket page and the
// emails so the wording and units never drift apart.
export function wellTestRows(r: WellTestRow): [string, string][] {
  return [
    ['Oil (bbl/d)', formatRate(r.Well_Test_Oil_Rate)],
    ['Gas (mcf/d)', formatRate(r.Well_Test_Gas_Rate)],
    ['Water (bbl/d)', formatRate(r.Well_Test_Water_Rate)],
    ['Well Test Date', formatDateOnly(r.Well_Test_Date)],
    ['Well Production Status', parseWellProductionStatus(r.Well_Production_Status) ?? '—'],
  ]
}

// Turns whatever a client sent into safe column values for
// Maintenance_Form_Submission. Only well tickets carry a well test.
export function wellTestColumns(body: Record<string, unknown>) {
  const isWell = body.Location_Type === 'Well'
  const oil = isWell ? parseRate(body.Well_Test_Oil_Rate) : null
  const gas = isWell ? parseRate(body.Well_Test_Gas_Rate) : null
  const water = isWell ? parseRate(body.Well_Test_Water_Rate) : null
  const any = oil !== null || gas !== null || water !== null
  const source: WellTestSource | null = !any
    ? null
    : body.Well_Test_Source === 'snowflake' ? 'snowflake' : 'manual'
  return {
    Well_Test_Oil_Rate: oil,
    Well_Test_Gas_Rate: gas,
    Well_Test_Water_Rate: water,
    Well_Test_Date: any ? parseDateOnly(body.Well_Test_Date) : null,
    Well_Test_Source: source,
    Well_Production_Status: isWell ? parseWellProductionStatus(body.Well_Production_Status) : null,
  }
}
