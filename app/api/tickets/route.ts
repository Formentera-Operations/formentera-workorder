import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase'
import { sendMail } from '@/lib/mailer'
import { newTicketEmail, newTicketDispatchEmail, selfDispatchEmail } from '@/lib/email-templates'
import { wellTestColumns } from '@/lib/well-test'

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url)
  const mode = searchParams.get('mode') // 'mine' | 'all'
  const userEmail = searchParams.get('userEmail') || ''
  const userName = searchParams.get('userName') || ''
  const search = searchParams.get('search') || ''
  const ticketId = searchParams.get('ticketId') || ''
  const startDate = searchParams.get('startDate') || ''
  const endDate = searchParams.get('endDate') || ''
  const asset = searchParams.get('asset') || ''
  const department = searchParams.get('department') || ''
  const locationType = searchParams.get('locationType') || ''
  const field = searchParams.get('field') || ''
  const equipment = searchParams.get('equipment') || ''
  const status = searchParams.get('status') || ''
  const foreman = searchParams.get('foreman') || ''
  const submittedBy = searchParams.get('submittedBy') || ''
  const finalCostPending = searchParams.get('finalCostPending') === 'true'
  const userAssetsParam = searchParams.get('userAssets') || ''
  const userAssets = userAssetsParam ? userAssetsParam.split(',').map(a => a.trim()).filter(Boolean) : []
  const page = parseInt(searchParams.get('page') || '0')
  const pageSize = parseInt(searchParams.get('pageSize') || '20')

  try {
    const db = supabaseAdmin()

    let query = db
      .from('workorder_ticket_list')
      .select(`
        id, Department, Issue_Date, Location_Type, Field, Route, Facility,
        Equipment_Type, Equipment, Issue_Description, Issue_Photos,
        Well, Created_by_Email, Created_by_Name, Ticket_Status,
        Asset, Area, assigned_foreman, Estimate_Cost, last_activity_ts,
        Dispatch(work_order_decision, production_foreman, maintenance_foreman, date_assigned, Estimate_Cost)
      `, { count: 'exact' })

    // Mode: mine = only tickets the user created or is assigned to
    if (mode === 'mine') {
      query = query.or(
        `Created_by_Email.ilike.${userEmail},Created_by_Name.ilike.${userName},assigned_foreman.ilike.${userName}`
      )
    }

    // Restrict to user's assets unless admin (empty userAssets = sees all)
    if (userAssets.length > 0) query = query.in('Asset', userAssets)

    // Filters
    if (ticketId) query = query.eq('id', parseInt(ticketId))
    if (search) {
      // Split the query into whitespace-separated tokens, then require EVERY
      // token to appear within a SINGLE column — `or(and(col~t1, col~t2, …))`
      // per column. So "sat 9" matches a facility literally named "… SAT 9",
      // and "txl 0832" matches the well "TXL N #0832", but a word can't be
      // satisfied by one column while another word is satisfied by a different
      // column. That cross-column spread was the bug: "sat 9" matched any
      // "SAT …" facility whose well number merely contained a 9 (e.g. #2904),
      // flooding the results and burying the real "SAT 9". Tokens are stripped
      // of the logic-tree delimiters , ( ) so a stray one can't break parsing.
      //
      // Ticket-ID lookup has its own exact-match field above, so it's left out
      // (an id::text cast isn't valid inside an .or() tree anyway). Foreman,
      // Submitted By, Equipment, Field, and Route are excluded too — they each
      // have their own filter dropdown.
      const searchCols = ['Issue_Description', 'Facility', 'Well']
      const tokens = search.split(/\s+/).map(t => t.replace(/[,()]/g, '').trim()).filter(Boolean)
      if (tokens.length) {
        const groups = searchCols.map(c => `and(${tokens.map(t => `${c}.ilike.%${t}%`).join(',')})`).join(',')
        query = query.or(groups)
      }
    }
    if (startDate) query = query.gte('Issue_Date', startDate)
    if (endDate) query = query.lte('Issue_Date', endDate + 'T23:59:59')
    if (asset && asset !== 'All') query = query.ilike('Asset', asset)
    if (department && department !== 'All') query = query.eq('Department', department)
    if (locationType && locationType !== 'All') query = query.eq('Location_Type', locationType)
    if (field && field !== 'All') query = query.eq('Field', field)
    if (equipment && equipment !== 'All') query = query.eq('Equipment', equipment)
    if (status && status !== 'All') {
      // 'Active' is a UI shortcut used by the weekly-reminder email button:
      // expands to Open + In Progress so the foreman lands on exactly the
      // tickets shown in the email.
      if (status === 'Active') {
        query = query.in('Ticket_Status', ['Open', 'In Progress'])
      } else {
        query = query.eq('Ticket_Status', status)
      }
    }
    if (foreman && foreman !== 'All') query = query.eq('assigned_foreman', foreman)
    if (submittedBy && submittedBy !== 'All') query = query.eq('Created_by_Name', submittedBy)

    query = query
      .order('last_activity_ts', { ascending: false })
      .order('id', { ascending: false })
      .range(page * pageSize, (page + 1) * pageSize - 1)

    const { data, error, count } = await query

    if (error) throw error

    // Filter finalCostPending in memory (requires joining vendor_payment_details)
    let results = data || []
    if (finalCostPending) {
      const ids = results.map((r: Record<string, unknown>) => r.id)
      const { data: vpd } = await db
        .from('vendor_payment_details')
        .select('ticket_id, total_cost')
        .in('ticket_id', ids)
      const vpdMap = new Map((vpd || []).map((v: Record<string, unknown>) => [v.ticket_id, v.total_cost]))
      results = results.filter((r: Record<string, unknown>) => !vpdMap.get(r.id))
    }

    return NextResponse.json({ data: results, count })
  } catch (error) {
    console.error('Tickets fetch error:', error)
    return NextResponse.json({ error: 'Failed to fetch tickets' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const db = supabaseAdmin()

    // Idempotency: if the client supplied a stable request id (one UUID per
    // submit attempt), check for an existing row first. Catches retries from
    // the offline replay path, double-submits across tabs, and anything that
    // slipped past the read-then-insert race in the duplicate guard below.
    if (typeof body.client_request_id === 'string' && body.client_request_id) {
      const { data: existing } = await db
        .from('Maintenance_Form_Submission')
        .select('*')
        .eq('client_request_id', body.client_request_id)
        .maybeSingle()
      if (existing) return NextResponse.json(existing, { status: 200 })
    }

    // Duplicate guard: if an active ticket exists on the same Well+Equipment
    // (or Facility+Equipment) and the user hasn't acknowledged it
    // (force !== true), return 409 with the matches.
    if (!body.force && body.Equipment && (body.Well || body.Facility)) {
      let dupQuery = db
        .from('workorder_ticket_list')
        .select('id, Ticket_Status, Issue_Date, Created_by_Name, Issue_Description, assigned_foreman, Equipment, Well, Facility')
        .eq('Equipment', body.Equipment)
        .neq('Ticket_Status', 'Closed')
        .order('Issue_Date', { ascending: false })
        .limit(5)
      if (body.Well) dupQuery = dupQuery.eq('Well', body.Well)
      else if (body.Facility) dupQuery = dupQuery.eq('Facility', body.Facility)
      const { data: dupes } = await dupQuery
      if (dupes && dupes.length > 0) {
        return NextResponse.json({ duplicates: dupes }, { status: 409 })
      }
    }

    const insertResult = await db
      .from('Maintenance_Form_Submission')
      .insert([{
        Department: body.Department,
        Issue_Date: new Date().toISOString(),
        Location_Type: body.Location_Type,
        Field: body.Field,
        Route: body.Route,
        Facility: body.Facility || null,
        Equipment_Type: body.Equipment_Type,
        Equipment: body.Equipment,
        Issue_Description: body.Issue_Description,
        Troubleshooting_Conducted: body.Troubleshooting_Conducted || null,
        Issue_Photos: body.Issue_Photos || [],
        Well: body.Well || null,
        Well_UNITID: body.Well_UNITID || null,
        Created_by_Email: body.Created_by_Email,
        Created_by_Name: body.Created_by_Name,
        Ticket_Status: (body.assigned_foreman || body.Self_Dispatch_Assignee) ? 'In Progress' : 'Open',
        Asset: body.Asset,
        Area: body.Area,
        Self_Dispatch_Assignee: body.Self_Dispatch_Assignee || null,
        assigned_foreman: body.assigned_foreman || null,
        Estimate_Cost: body.Estimate_Cost != null ? body.Estimate_Cost : null,
        // Sanitised, never required here: phones still running a cached older
        // copy of the app (and tickets queued offline before this shipped)
        // submit without a well test and must not be rejected.
        ...wellTestColumns(body),
        client_request_id: typeof body.client_request_id === 'string' ? body.client_request_id : null,
      }])
      .select()
      .single()

    let { data, error } = insertResult

    // Concurrent insert with same idempotency key — the unique partial index
    // rejects the second one. Fetch and return the row that won the race so
    // the client treats it as a successful submit.
    if (error && (error as { code?: string }).code === '23505' && body.client_request_id) {
      const { data: winner } = await db
        .from('Maintenance_Form_Submission')
        .select('*')
        .eq('client_request_id', body.client_request_id)
        .maybeSingle()
      if (winner) return NextResponse.json(winner, { status: 200 })
    }

    if (error) throw error
    if (!data) throw new Error('Insert returned no data')

    // Scenario 1: no foreman, no self-dispatch — send new ticket email
    if (!body.assigned_foreman && !body.Self_Dispatch_Assignee) {
      const { subject, html } = newTicketEmail(data)
      await sendMail({ to: body.Created_by_Email, subject, html }).catch(err =>
        console.error('NewTicket email failed:', err)
      )
    }

    // Scenario 2: foreman assigned — insert dispatch row + send emails
    if (body.assigned_foreman) {
      await db.from('Dispatch').insert([{
        ticket_id: data.id,
        date_assigned: new Date().toISOString(),
        created_at: new Date().toISOString(),
        work_order_decision: 'Proceed with Repair',
        maintenance_foreman: body.assigned_foreman,
        ticket_status: 'In Progress',
      }])

      const { subject, html } = newTicketDispatchEmail(data, {
        maintenance_foreman: body.assigned_foreman,
        date_assigned: new Date().toISOString(),
        work_order_decision: 'Proceed with Repair',
      })
      const { data: emp } = await db
        .from('employees')
        .select('work_email')
        .ilike('name', body.assigned_foreman)
        .single()
      const foremanEmail = emp?.work_email
      const recipients = [body.Created_by_Email, foremanEmail].filter(Boolean).join(',')
      await sendMail({ to: recipients, subject, html }).catch(err =>
        console.error('NewTicketDispatch email failed:', err)
      )
    }

    // Scenario 3: self-dispatch — insert dispatch row + send email to submitter
    if (body.Self_Dispatch_Assignee) {
      await db.from('Dispatch').insert([{
        ticket_id: data.id,
        date_assigned: new Date().toISOString(),
        created_at: new Date().toISOString(),
        work_order_decision: 'Proceed with Repair',
        self_dispatch_assignee: body.Self_Dispatch_Assignee,
        ticket_status: 'In Progress',
        Estimate_Cost: body.Estimate_Cost != null ? body.Estimate_Cost : null,
      }])

      const { subject, html } = selfDispatchEmail(data, {
        self_dispatch_assignee: body.Self_Dispatch_Assignee,
        date_assigned: new Date().toISOString(),
        work_order_decision: 'Proceed with Repair',
      })
      await sendMail({ to: body.Created_by_Email, subject, html }).catch(err =>
        console.error('SelfDispatch email failed:', err)
      )
    }

    return NextResponse.json(data, { status: 201 })
  } catch (error) {
    console.error('Ticket create error:', error)
    return NextResponse.json({ error: 'Failed to create ticket' }, { status: 500 })
  }
}
