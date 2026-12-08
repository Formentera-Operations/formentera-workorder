import { NextResponse } from 'next/server'
import { snowflakeQuery } from '@/lib/snowflake'
import { getUserScope } from '@/lib/user-scope'
import { parseRate, type WellTestLookup } from '@/lib/well-test'

export const dynamic = 'force-dynamic'

type Row = {
  TEST_DATE: string | null
  OIL_RATE: number | null
  GAS_RATE: number | null
  WATER_RATE: number | null
}

const NOT_FOUND: WellTestLookup = { found: false, testDate: null, oil: null, gas: null, water: null }

// Latest usable production well test for a well, as daily rates.
//
// The app identifies a well by its ProdView unit id (UNITID). FCT_WELL_TEST is
// keyed by EID, so DIM_WELL bridges the two. "Usable" means: a production test
// (not a reservoir test), not flagged invalid, tied to a resolved well, not
// dated in the future, and carrying at least one rate — the table also holds
// placeholder rows with no volumes at all, which would pre-fill nothing.
//
// Production rates are asset-sensitive, so the caller's assets come from the
// verified session (never the request) and the well must belong to one of
// them. An empty asset list means unrestricted (admins / analysts), matching
// lib/user-scope.ts.
export async function GET(
  _req: Request,
  { params }: { params: { unitId: string } },
) {
  try {
    const scope = await getUserScope()
    if (!scope) return NextResponse.json({ error: 'Not authorized' }, { status: 401 })

    const unitId = (params.unitId || '').trim()
    if (!unitId) return NextResponse.json(NOT_FOUND)

    const binds: string[] = [unitId]
    let assetClause = ''
    if (scope.assets.length > 0) {
      assetClause = `
        AND EXISTS (
          SELECT 1
          FROM FO_STAGE_DB.DEV_INTERMEDIATE.RETOOL_WELL_FACILITY rw
          WHERE rw.UNITID = w.PRODVIEW_UNIT_ID
            AND rw."Asset" IN (${scope.assets.map(() => '?').join(', ')})
        )`
      binds.push(...scope.assets)
    }

    const sql = `
      SELECT
        TO_CHAR(t.TEST_DATE, 'YYYY-MM-DD') AS TEST_DATE,
        t.OIL_COND_RATE_BBL_PER_DAY        AS OIL_RATE,
        t.GAS_RATE_MCF_PER_DAY             AS GAS_RATE,
        t.WATER_RATE_BBL_PER_DAY           AS WATER_RATE
      FROM FO_PRODUCTION_DB.GOLD_ASSET_HIERARCHY.DIM_WELL w
      JOIN FO_PRODUCTION_DB.GOLD_PRODUCTION.FCT_WELL_TEST t
        ON t.EID = w.EID
      WHERE w.PRODVIEW_UNIT_ID = ?
        AND t.TEST_CATEGORY = 'production'
        AND COALESCE(t.INVALID_TEST, '0') <> '1'
        AND NOT COALESCE(t.IS_EID_UNRESOLVED, FALSE)
        AND t.TEST_DATE < DATEADD(day, 1, CURRENT_DATE())
        AND (
          t.OIL_COND_RATE_BBL_PER_DAY IS NOT NULL
          OR t.GAS_RATE_MCF_PER_DAY IS NOT NULL
          OR t.WATER_RATE_BBL_PER_DAY IS NOT NULL
        )${assetClause}
      ORDER BY t.TEST_DATE DESC, t._LOADED_AT DESC
      LIMIT 1
    `
    const rows = await snowflakeQuery<Row>(sql, binds)
    const row = rows[0]
    if (!row) return NextResponse.json(NOT_FOUND)

    // parseRate drops negatives and non-numbers to null, so a bad reading
    // leaves that one box blank for the user instead of pre-filling garbage.
    const result: WellTestLookup = {
      found: true,
      testDate: row.TEST_DATE,
      oil: parseRate(row.OIL_RATE),
      gas: parseRate(row.GAS_RATE),
      water: parseRate(row.WATER_RATE),
    }
    return NextResponse.json(result)
  } catch (error) {
    console.error('Well test lookup error:', error)
    const message = error instanceof Error ? error.message : 'Failed to fetch well test'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
