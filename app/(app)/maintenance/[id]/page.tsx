'use client'
import { useState, useEffect, useRef } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowLeft, ChevronDown, Camera, X, Trash2 } from 'lucide-react'
import Accordion from '@/components/ui/Accordion'
import LocationDropdowns from '@/components/forms/LocationDropdowns'
import WellTestFields from '@/components/forms/WellTestFields'
import FilterSelect from '@/components/ui/FilterSelect'
import { useAuth } from '@/components/AuthProvider'
import { formatDate, formatDateShort, DEPARTMENTS, COMPRESSOR_STATION_ASSET, locationTypesForAsset, WORK_ORDER_DECISIONS, FINAL_STATUSES, PRIORITY_OPTIONS, utcToLocalInput, localInputToUtc, diffEqual, newRequestId } from '@/lib/utils'
import CommentsSection from '@/components/ui/CommentsSection'
import { queuedMutate } from '@/lib/queued-mutate'
import { cachedFetch, cachedFetchSwr } from '@/lib/cached-fetch'
import { uploadPhoto } from '@/lib/upload-photo'
import { isPhotoRef, deletePhoto, refToId } from '@/lib/offline-photos'
import { useOutbox } from '@/lib/use-outbox'
import { buildOptimisticView } from '@/lib/optimistic-ticket'
import PhotoImg from '@/components/ui/PhotoImg'
import { hasWellTest, isValidRate, rateToInput, wellTestRows } from '@/lib/well-test'
import type { LocationType } from '@/types'

type Tab = 'Summary' | 'Initial Report' | 'Dispatch' | 'Repairs / Closeout'

export default function MaintenanceTicketPage() {
  const router = useRouter()
  const { id } = useParams()
  const { userName, userEmail, role, assets: userAssets, loading: authLoading } = useAuth()
  const { actions: outboxActions } = useOutbox()
  const [tab, setTab] = useState<Tab>('Summary')
  const [expandAll, setExpandAll] = useState(false)
  const [data, setData] = useState<Record<string, unknown> | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [irPhotos, setIrPhotos] = useState<string[]>([])
  const [uploadingPhotos, setUploadingPhotos] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [deletePhotoIdx, setDeletePhotoIdx] = useState<number | null>(null)
  const [employees, setEmployees] = useState<{ id: number; name: string }[]>([])
  const [vendors, setVendors] = useState<string[]>([])
  // The current user's most-used vendors, pinned to the top of the vendor
  // picker on the closeout tab. Fetched per user; degrades to an empty list
  // (just the full vendor list) on error or for users with no history.
  const [topVendors, setTopVendors] = useState<string[]>([])
  const [equipmentTypes, setEquipmentTypes] = useState<{ id: string; equipment_type: string }[]>([])
  const [equipment, setEquipment] = useState<{ id: number; equip_name: string }[]>([])
  const [afes, setAfes] = useState<{ number: string; description: string }[]>([])
  const [afesAll, setAfesAll] = useState<{ number: string; description: string }[]>([])
  const [wellAfes, setWellAfes] = useState<{ number: string; jobCategory: string; jobTypePrimary: string }[] | null>(null)

  // Initial Report form state
  const [irForm, setIrForm] = useState<Record<string, string | boolean>>({})
  // Dispatch form state
  const [dispForm, setDispForm] = useState<Record<string, string | boolean>>({})
  // Repairs form state
  const [repForm, setRepForm] = useState<Record<string, string | boolean>>({})
  const [vendorRows, setVendorRows] = useState<{ vendor: string; cost: string; pending: boolean }[]>([{ vendor: '', cost: '', pending: false }])
  // True when the foreman deliberately closes out with no vendor cost (e.g. a
  // utility restored power, no third-party charge). Gates the otherwise-
  // required vendor+cost so a no-cost closeout is an explicit choice rather
  // than a silently dropped value.
  const [noVendorCost, setNoVendorCost] = useState(false)
  const [repairPhotos, setRepairPhotos] = useState<string[]>([])
  const [uploadingRepairPhotos, setUploadingRepairPhotos] = useState(false)
  const [deleteRepairPhotoIdx, setDeleteRepairPhotoIdx] = useState<number | null>(null)
  // Ticket-delete confirmation modal.
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [deleteReason, setDeleteReason] = useState('')
  const [deletingTicket, setDeletingTicket] = useState(false)

  // Mirror the new-ticket form's Wheeler lock on the Initial Report tab so a
  // foreman whose assigned assets have zero wells in the well-facility data is
  // forced to Location_Type='Facility' and can't toggle. Same data source and
  // logic as app/(app)/maintenance/new/page.tsx — see that file for the
  // future-proofing rationale (no hardcoded asset list).
  //
  // Guard: only auto-flip when the current Location_Type is empty or already
  // 'Facility'. Preserves any existing non-Facility value on a ticket the
  // foreman didn't create (e.g. after an asset reassignment) instead of
  // silently clobbering it on render.
  const [wfData, setWfData] = useState<Record<string, string[]> | null>(null)
  useEffect(() => {
    cachedFetch<Record<string, string[]>>('/api/well-facility', { cacheKey: 'well-facility' })
      .then(({ data }) => setWfData(data))
      .catch(() => {})
  }, [])

  // The current user's most-used vendors, for the "Most used" group at the top
  // of the vendor picker. Cached per user so it's instant on repeat closeouts
  // and available offline.
  useEffect(() => {
    const name = (userName || '').trim()
    if (!name) return
    cachedFetch<{ vendors?: string[] }>(
      `/api/vendors/most-used?user=${encodeURIComponent(name)}`,
      { cacheKey: `vendors:most-used:${name.toLowerCase()}` }
    )
      .then(({ data }) => setTopVendors(Array.isArray(data.vendors) ? data.vendors : []))
      .catch(() => {})
  }, [userName])

  const lockedToFacility = (() => {
    if (userAssets.length === 0) return false
    const assetCol = wfData?.Asset
    const wellCol = wfData?.WELLNAME
    if (!assetCol || !wellCol) return false
    const userSet = new Set(userAssets)
    for (let i = 0; i < assetCol.length; i++) {
      if (userSet.has(assetCol[i]) && wellCol[i] && String(wellCol[i]).trim() !== '') {
        return false
      }
    }
    return true
  })()

  useEffect(() => {
    if (!lockedToFacility) return
    const current = irForm.Location_Type as string | undefined
    if (current && current !== '' && current !== 'Facility') return
    setIrForm(f => f.Location_Type === 'Facility' ? f : { ...f, Location_Type: 'Facility' })
  }, [lockedToFacility, irForm.Location_Type])

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  function initForms(td: any) {
    const t = td.ticket || {} as any
    setIrPhotos(Array.isArray(t.Issue_Photos) ? t.Issue_Photos : [])
    setIrForm({
      Department: t.Department || '',
      Location_Type: t.Location_Type || '',
      Asset: t.Asset || '',
      Field: t.Field || '',
      Well: t.Well || '',
      Facility: t.Facility || '',
      Area: t.Area || '',
      Route: t.Route || '',
      Equipment_Type: t.Equipment_Type || '',
      Equipment: t.Equipment || '',
      Issue_Description: t.Issue_Description || '',
      Troubleshooting_Conducted: t.Troubleshooting_Conducted || '',
      assigned_foreman: t.assigned_foreman || '',
      Self_Dispatch: !!t.Self_Dispatch_Assignee,
      Estimate_Cost: t.Estimate_Cost != null ? String(t.Estimate_Cost) : '',
      Well_Test_Oil_Rate: rateToInput(t.Well_Test_Oil_Rate),
      Well_Test_Gas_Rate: rateToInput(t.Well_Test_Gas_Rate),
      Well_Test_Water_Rate: rateToInput(t.Well_Test_Water_Rate),
      Well_Test_Date: t.Well_Test_Date || '',
      Well_Production_Status: t.Well_Production_Status || '',
    })

    const d = (td.dispatch || [])[0] || {}
    setDispForm({
      work_order_decision: d.work_order_decision || '',
      Estimate_Cost: t.Estimate_Cost != null ? String(t.Estimate_Cost) : (d.Estimate_Cost != null ? String(d.Estimate_Cost) : ''),
      assigned_foreman: d.maintenance_foreman || t.assigned_foreman || '',
      additional_assignee: d.production_foreman || '',
      date_assigned: d.date_assigned || new Date().toISOString(),
    })

    const rc = td.repairs || {}
    setRepairPhotos(Array.isArray(rc.repair_images) ? rc.repair_images : [])
    const vd = td.vendors || {}
    setRepForm({
      final_status: rc.final_status || '',
      start_date: rc.start_date || new Date().toISOString(),
      Work_Order_Type: rc.Work_Order_Type || '',
      AFE_Number: rc.AFE_Number || '',
      Job_Category: rc.Job_Category || '',
      Job_Type_Primary: rc.Job_Type_Primary || '',
      Priority_of_Issue: rc.Priority_of_Issue || 'Low',
      repair_details: rc.repair_details || '',
      date_completed: rc.date_completed || '',
    })

    const rows: { vendor: string; cost: string; pending: boolean }[] = []
    for (let i = 1; i <= 7; i++) {
      const vKey = i === 1 ? 'vendor' : `vendor_${i}`
      const cKey = i === 1 ? 'vendor_cost' : `vendor_cost_${i}`
      if (vd[vKey]) {
        const cost = vd[cKey]
        const pending = cost === null || cost === undefined || cost === 0
        rows.push({ vendor: vd[vKey] as string, cost: pending ? '' : String(cost), pending })
      }
    }
    const awaitingFinalCost = rc.final_status === 'Repaired - Awaiting Final Cost'
    if (rows.length === 0) rows.push({ vendor: '', cost: '', pending: awaitingFinalCost })
    setVendorRows(rows)
    // Pre-check "No vendor cost" when re-opening a closeout that was already
    // finalized with no vendor, so editing it doesn't suddenly demand one.
    setNoVendorCost(!!rc.final_status && !awaitingFinalCost && !rows.some(r => r.vendor))
  }

  useEffect(() => {
    Promise.all([
      fetch(`/api/tickets/${id}`).then(r => r.json()),
      fetch('/api/employees').then(r => r.json()),
      fetch('/api/vendors').then(r => r.json()),
    ]).then(([ticketData, emps, vends]) => {
      setData(ticketData)
      setEmployees(emps || [])
      setVendors(vends || [])
      initForms(ticketData)
      setLoading(false)
    })
  }, [id])

  // Compressor stations and midstream master meters reuse the Facility
  // equipment library (no separate equipment set for either), so map those
  // location types to 'Facility' for the equipment lookups.
  const equipmentMatch =
    irForm.Location_Type === 'Compressor Station' || irForm.Location_Type === 'Midstream Master Meters'
      ? 'Facility'
      : (irForm.Location_Type as string)

  useEffect(() => {
    const locType = irForm.Location_Type as string
    if (locType) {
      // Same SWR treatment as the new-ticket form — cached value renders
      // immediately, network refreshes in-place. The previous raw fetch
      // here didn't use the cache at all, so editing Location Type on
      // the detail page always blocked on a fresh network call.
      cachedFetchSwr<typeof equipmentTypes>(
        `/api/equipment?type=types&locationMatch=${encodeURIComponent(equipmentMatch)}`,
        {
          cacheKey: `equipment-types:${equipmentMatch}`,
          onCached: (data) => setEquipmentTypes(data),
        }
      )
        .then(({ data }) => setEquipmentTypes(data))
        .catch(() => {})
    }
  }, [irForm.Location_Type, equipmentMatch])

  useEffect(() => {
    const eqType = irForm.Equipment_Type as string
    const locType = irForm.Location_Type as string
    if (eqType && locType) {
      cachedFetchSwr<typeof equipment>(
        `/api/equipment?type=equipment&equipmentType=${encodeURIComponent(eqType)}&locationMatch=${equipmentMatch}`,
        {
          cacheKey: `equipment:${equipmentMatch}:${eqType}`,
          onCached: (data) => setEquipment(data),
        }
      )
        .then(({ data }) => setEquipment(data))
        .catch(() => {})
    }
  }, [irForm.Equipment_Type, irForm.Location_Type, equipmentMatch])

  useEffect(() => {
    const wot = String(repForm.Work_Order_Type || '')
    if (wot.startsWith('AFE') && afes.length === 0) {
      // SWR: paint the dropdown from cache instantly (Job_Category and
      // Job_Type_Primary auto-fill off this list once an AFE is picked),
      // then refresh from the network in the background. Was previously
      // a raw fetch with no cache — every "Work Order Type → AFE" flip
      // blocked on the network and failed entirely offline.
      cachedFetchSwr<typeof afes>(
        '/api/afe',
        {
          cacheKey: 'afe:list',
          onCached: (data) => { if (Array.isArray(data)) setAfes(data) },
        }
      )
        .then(({ data }) => { if (Array.isArray(data)) setAfes(data) })
        .catch(() => {})
    }
  }, [repForm.Work_Order_Type, afes.length])

  useEffect(() => {
    const wot = String(repForm.Work_Order_Type || '')
    const unitId = (data?.ticket as Record<string, unknown> | undefined)?.Well_UNITID as string | undefined
    if (!wot.startsWith('AFE') || !unitId) return
    if (wellAfes === null) {
      cachedFetchSwr<typeof wellAfes>(
        `/api/wells/${encodeURIComponent(unitId)}/afes`,
        {
          cacheKey: `wells:${unitId}:afes`,
          onCached: (data) => { if (Array.isArray(data)) setWellAfes(data) },
        }
      )
        .then(({ data }) => { if (Array.isArray(data)) setWellAfes(data) })
        .catch(() => {})
    }
    if (afesAll.length === 0) {
      cachedFetchSwr<typeof afesAll>(
        '/api/afe?scope=all',
        {
          cacheKey: 'afe:list:all',
          onCached: (data) => { if (Array.isArray(data)) setAfesAll(data) },
        }
      )
        .then(({ data }) => { if (Array.isArray(data)) setAfesAll(data) })
        .catch(() => {})
    }
  }, [repForm.Work_Order_Type, data, wellAfes, afesAll.length])

  // When Final Status switches to Awaiting Final Cost, default empty-cost vendor rows to pending
  useEffect(() => {
    if (repForm.final_status !== 'Repaired - Awaiting Final Cost') return
    setVendorRows(rows => rows.map(r => (!r.cost && !r.pending ? { ...r, pending: true } : r)))
  }, [repForm.final_status])

  // When the user checks Cost pending on any vendor row, flip Final Status to Awaiting Final Cost
  useEffect(() => {
    const hasPending = vendorRows.some(r => r.vendor && r.pending)
    if (hasPending && repForm.final_status !== 'Repaired - Awaiting Final Cost') {
      setRep('final_status', 'Repaired - Awaiting Final Cost')
    }
  }, [vendorRows, repForm.final_status])

  // Auto-fill Job_Category and Job_Type_Primary when wellAfes lands and AFE_Number is set
  useEffect(() => {
    if (!wellAfes) return
    const afeNumber = String(repForm.AFE_Number || '')
    if (!afeNumber) return
    const match = wellAfes.find(w => w.number === afeNumber)
    if (!match) return
    if (!repForm.Job_Category && match.jobCategory) setRep('Job_Category', match.jobCategory)
    if (!repForm.Job_Type_Primary && match.jobTypePrimary) setRep('Job_Type_Primary', match.jobTypePrimary)
  }, [wellAfes, repForm.AFE_Number, repForm.Job_Category, repForm.Job_Type_Primary])

  // Optimistic overlay of queued actions for this ticket. Lifted here so the
  // refresh-on-drain effect below can stay above the loading early return
  // (rules of hooks).
  const ticketIdNum = typeof id === 'string' ? parseInt(id, 10) : NaN
  const optimistic = buildOptimisticView(outboxActions, Number.isNaN(ticketIdNum) ? -1 : ticketIdNum, userName)

  // When the queue drains for this ticket (pending → empty), pull fresh
  // server data so the page transitions out of the optimistic overlay into
  // the real persisted state.
  const prevHadPendingRef = useRef(false)
  useEffect(() => {
    if (loading) return
    if (prevHadPendingRef.current && !optimistic.hasPending) {
      void (async () => {
        try {
          const res = await fetch(`/api/tickets/${id}`)
          const updated = await res.json()
          setData(updated)
          initForms(updated)
        } catch { /* offline — ignore */ }
      })()
    }
    prevHadPendingRef.current = optimistic.hasPending
  }, [optimistic.hasPending, loading, id])

  // Block render until both the ticket payload AND auth (role + assets)
  // are ready — otherwise isReadOnly is derived from defaults
  // (role=field_user, userAssets=[]) and the form briefly renders disabled
  // before flipping to editable when AuthProvider settles. That flip is
  // the flicker users see on deeplinks.
  if (loading || authLoading) return (
    <div className="flex items-center justify-center min-h-screen">
      <div className="text-sm text-gray-400">Loading…</div>
    </div>
  )

  const ticket = (data?.ticket || {}) as Record<string, unknown>
  const dispatch = ((data?.dispatch || []) as Record<string, unknown>[])[0] || {}

  const isSelfDispatchedByMe = !!(
    ticket.Self_Dispatch_Assignee &&
    String(ticket.Self_Dispatch_Assignee).toLowerCase() === (userName || '').toLowerCase()
  )
  const ticketAsset = ticket.Asset as string
  const isInMyAsset = userAssets.length === 0 || userAssets.includes(ticketAsset)
  const isReadOnly =
    role === 'analyst' ? true :
    role === 'admin' ? false :
    role === 'foreman' ? !isInMyAsset :
    !isSelfDispatchedByMe // field_user default
  // Back-fill case: a field_user who created the ticket without picking a
  // foreman can come back and add one. Save routes through /api/dispatch so
  // the foreman gets the same Dispatch row + email as if they'd been picked
  // at submission. Gated to: role is field_user, current user is the
  // original submitter, no foreman is assigned yet, and the ticket wasn't
  // self-dispatched. Once dispatched, assigned_foreman is filled and this
  // affordance disappears.
  const isOriginalSubmitter = !!ticket.Created_by_Email &&
    String(ticket.Created_by_Email).toLowerCase() === (userEmail || '').toLowerCase()
  const canSetInitialForeman =
    role === 'field_user' &&
    isOriginalSubmitter &&
    !ticket.assigned_foreman &&
    !ticket.Self_Dispatch_Assignee
  // Delete authorization. Server re-checks this against the session cookie,
  // so a client-side bypass would just get a 403 from the API.
  //   admin       — any ticket
  //   foreman     — any ticket on their assigned assets
  //   field_user  — only tickets they personally submitted
  //   analyst     — never
  const canDelete =
    role === 'admin' ? true :
    role === 'foreman' ? isInMyAsset :
    role === 'field_user' ? isOriginalSubmitter :
    false
  const repairs = (data?.repairs || {}) as Record<string, unknown>
  const vendorData = (data?.vendors || {}) as Record<string, unknown>
  const serverComments = (data?.comments || []) as Record<string, unknown>[]

  const optimisticStatus = optimistic.resultingStatus || (ticket.Ticket_Status as string ?? '')
  const hasOptimisticEstCost =
    !!optimistic.pendingDispatch &&
    !!(optimistic.pendingDispatch.body as Record<string, unknown> | undefined)?.Estimate_Cost

  // Filter out comments the foreman queued for deletion, then append any
  // queued new comments with a synthetic negative id (CommentsSection keys
  // off id) and a _pending flag so the row renders a Syncing pill.
  const comments = (() => {
    const kept = serverComments.filter(c => {
      const cid = c.id as number | undefined
      return typeof cid !== 'number' || !optimistic.pendingCommentDeletes.has(cid)
    })
    const appended = optimistic.pendingComments.map((p, idx) => ({
      id: -(idx + 1),
      body: p.body,
      author_name: p.author_name,
      author_email: '',
      created_at: p.created_at,
      parent_id: p.parent_id,
      _pending: true,
      _outboxId: p.outboxId,
    } as Record<string, unknown>))
    return [...kept, ...appended]
  })()



  const setIr = (k: string, v: string | boolean) => setIrForm(f => ({ ...f, [k]: v }))
  const setDisp = (k: string, v: string | boolean) => setDispForm(f => ({ ...f, [k]: v }))
  const setRep = (k: string, v: string | boolean) => setRepForm(f => ({ ...f, [k]: v }))

  async function saveInitialReport() {
    setSaving(true)
    try {
      const loadedTs = ((data?.ticket as Record<string, unknown> | undefined)?.updated_at as string | undefined) || null
      const loaded = (data?.ticket || {}) as Record<string, unknown>

      // Well test rides only on well tickets. Rates are optional here (tickets
      // filed before the section existed have none) but must be real numbers.
      const isWellTicket = irForm.Location_Type === 'Well'
      const rateKeys = ['Well_Test_Oil_Rate', 'Well_Test_Gas_Rate', 'Well_Test_Water_Rate'] as const
      if (isWellTicket && rateKeys.some(k => irForm[k] !== '' && !isValidRate(String(irForm[k] ?? '')))) {
        toast.error('Well Test rates must be numbers.', { duration: 5000 })
        return
      }
      const wellTestRate = (k: typeof rateKeys[number]) =>
        isWellTicket && irForm[k] ? parseFloat(irForm[k] as string) : null

      // Proposed values for every Initial-Report field. We compare each to
      // the loaded snapshot and only PATCH the ones that actually changed —
      // so a stale offline edit can't overwrite unrelated columns somebody
      // else touched (Equipment, foreman, etc.) and Apply anyway in the
      // failed-sync modal is genuinely safe.
      const proposed: Record<string, unknown> = {
        Department: irForm.Department,
        Location_Type: irForm.Location_Type,
        Asset: irForm.Asset,
        Field: irForm.Field,
        Well: irForm.Well || null,
        Facility: irForm.Facility || null,
        Area: irForm.Area,
        Route: irForm.Route,
        Equipment_Type: irForm.Equipment_Type,
        Equipment: irForm.Equipment,
        Issue_Description: irForm.Issue_Description,
        Troubleshooting_Conducted: irForm.Troubleshooting_Conducted,
        assigned_foreman: irForm.assigned_foreman,
        Estimate_Cost: irForm.Estimate_Cost ? parseFloat(irForm.Estimate_Cost as string) : null,
        Issue_Photos: irPhotos,
        Well_Test_Oil_Rate: wellTestRate('Well_Test_Oil_Rate'),
        Well_Test_Gas_Rate: wellTestRate('Well_Test_Gas_Rate'),
        Well_Test_Water_Rate: wellTestRate('Well_Test_Water_Rate'),
        Well_Test_Date: isWellTicket && irForm.Well_Test_Date ? irForm.Well_Test_Date : null,
        Well_Production_Status: isWellTicket && irForm.Well_Production_Status ? irForm.Well_Production_Status : null,
      }

      const diff: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(proposed)) {
        if (!diffEqual(loaded[k], v)) diff[k] = v
      }
      // Any hand edit to the well test means it no longer matches Snowflake.
      if ([...rateKeys, 'Well_Test_Date'].some(k => k in diff)) {
        diff.Well_Test_Source = rateKeys.some(k => proposed[k] !== null) ? 'manual' : null
      }

      if (Object.keys(diff).length === 0) {
        toast.message('No changes to save.', { duration: 4000 })
        return
      }

      const result = await queuedMutate(`/api/tickets/${id}`, {
        method: 'PATCH',
        description: `Update ticket #${id}`,
        body: { ...diff, client_updated_at: loadedTs },
      })
      if (result.status === 412) {
        toast.error('This ticket was changed by someone else. Reloading to show the latest version — your edits weren\'t saved.', { duration: 7000 })
        await refreshData()
        return
      }
      if (!result.ok) {
        toast.error(result.error || 'Could not save initial report.', { duration: 6000 })
        return
      }
      if (result.queued) {
        toast.message('Saved offline — will sync when you\'re back online.', { duration: 5000 })
      } else {
        await refreshData()
        toast.success('Initial report updated.', { duration: 5000 })
      }
    } finally { setSaving(false) }
  }

  // Back-fill: field_user creator picks a foreman after submission. Routes
  // through /api/dispatch so the Dispatch row + email mirror what would have
  // happened if the foreman had been picked at submission time.
  async function saveBackfilledForeman() {
    const foreman = String(irForm.assigned_foreman || '').trim()
    if (!foreman) {
      toast.message('Pick a foreman first.', { duration: 4000 })
      return
    }
    setSaving(true)
    try {
      const loadedTs = ((data?.ticket as Record<string, unknown> | undefined)?.updated_at as string | undefined) || null
      const result = await queuedMutate('/api/dispatch', {
        method: 'POST',
        description: `Assign foreman to ticket #${id}`,
        body: {
          ticket_id: id,
          work_order_decision: 'Proceed with Repair',
          maintenance_foreman: foreman,
          production_foreman: null,
          date_assigned: new Date().toISOString(),
          current_user_email: userEmail,
          client_request_id: newRequestId(),
          client_updated_at: loadedTs,
        },
      })
      if (result.status === 412) {
        toast.error('This ticket was changed by someone else. Reloading to show the latest version — your edits weren\'t saved.', { duration: 7000 })
        await refreshData()
        return
      }
      if (!result.ok) {
        toast.error(result.error || 'Could not assign foreman.', { duration: 6000 })
        return
      }
      if (result.queued) {
        toast.message('Saved offline — will sync when you\'re back online.', { duration: 5000 })
      } else {
        await refreshData()
        toast.success('Foreman assigned.', { duration: 5000 })
      }
    } finally { setSaving(false) }
  }

  async function saveDispatch() {
    setSaving(true)
    try {
      const loadedTs = ((data?.ticket as Record<string, unknown> | undefined)?.updated_at as string | undefined) || null
      const result = await queuedMutate('/api/dispatch', {
        method: 'POST',
        description: `Dispatch ticket #${id}`,
        body: {
          ticket_id: id,
          work_order_decision: dispForm.work_order_decision,
          Estimate_Cost: dispForm.Estimate_Cost,
          maintenance_foreman: dispForm.assigned_foreman,
          production_foreman: dispForm.additional_assignee || null,
          date_assigned: dispForm.date_assigned,
          current_user_email: userEmail,
          // Idempotency key so a retried offline replay doesn't double-insert
          // (and double-email). Conflict guard so a stale dispatch can't
          // silently overwrite a status change someone else made online.
          client_request_id: newRequestId(),
          client_updated_at: loadedTs,
        },
      })
      if (result.status === 412) {
        toast.error('This ticket was changed by someone else. Reloading to show the latest version — your dispatch wasn\'t saved.', { duration: 7000 })
        await refreshData()
        return
      }
      if (!result.ok) {
        toast.error(result.error || 'Could not dispatch ticket.', { duration: 6000 })
        return
      }
      const decision = String(dispForm.work_order_decision || '')
      const isBacklog = decision.toLowerCase().startsWith('backlog')
      const hdr = ((data?.ticket as Record<string, unknown>)?.Well || (data?.ticket as Record<string, unknown>)?.Facility || `Ticket #${id}`) as string
      if (result.queued) {
        toast.message(`Saved offline — ${hdr} will dispatch when you\'re back online.`, { duration: 5000 })
      } else if (isBacklog) {
        toast.warning(`${hdr} is Backlogged • #${id} • ${decision}`, { duration: 5000 })
      } else {
        toast.success(`${hdr} - Dispatched`, { duration: 5000 })
      }
      returnToList()
    } finally { setSaving(false) }
  }

  async function refreshData() {
    const res = await fetch(`/api/tickets/${id}`)
    const updated = await res.json()
    setData(updated)
    initForms(updated)
  }

  // After a dispatch / closeout / delete, return the user to the list they
  // came from — preserving BOTH which list (My Tickets vs Maintenance) and
  // their pagination position, both of which the App Router restores on a
  // back navigation (the same thing the header back arrow does). A plain
  // router.push('/maintenance') instead always landed them on the
  // Maintenance tab at page 1, regardless of where they started.
  //
  // We first signal the list pages to refresh so the ticket they just
  // changed reflects its new status — offline saves already show optimistic
  // state via the outbox, but an online save isn't in the outbox, so without
  // this nudge the restored (cached) list would show the pre-save status.
  // The event carries no `descriptions`, so OfflineBanner stays silent.
  //
  // Falls back to the Maintenance list only when there's no in-app history to
  // pop — e.g. a deeplink straight into this ticket from the weekly-reminder
  // email, where there's no list behind us to return to.
  function returnToList() {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('formentera:sync-success'))
      if (window.history.length > 1) {
        router.back()
        return
      }
    }
    router.push('/maintenance')
  }

  const AUTO_COMPLETE_STATUSES = [
    'Repaired - Returned to Service',
    'No Action - Returned to Service',
    'Repaired - Awaiting Final Cost',
    'Decommissioned / Retired',
  ]

  async function saveRepairs() {
    if (repForm.start_date && repForm.date_completed && new Date(repForm.date_completed as string) < new Date(repForm.start_date as string)) {
      toast.error('Date Completed must be the same as or after the Start Date.', { duration: 6000 })
      return
    }
    setSaving(true)
    const filledVendors = noVendorCost ? [] : vendorRows.filter(r => r.vendor)
    const hasPendingCost = filledVendors.some(r => r.pending || !r.cost)
    const effectiveFinalStatus = hasPendingCost ? 'Repaired - Awaiting Final Cost' : repForm.final_status as string
    if (hasPendingCost && repForm.final_status !== 'Repaired - Awaiting Final Cost') {
      setRepForm(f => ({ ...f, final_status: 'Repaired - Awaiting Final Cost' }))
    }
    const autoDateCompleted =
      AUTO_COMPLETE_STATUSES.includes(effectiveFinalStatus) && !repForm.date_completed
        ? new Date().toISOString()
        : repForm.date_completed || null
    try {
      const loadedTs = ((data?.ticket as Record<string, unknown> | undefined)?.updated_at as string | undefined) || null
      const result = await queuedMutate('/api/repairs', {
        method: 'POST',
        description: `Repairs / Closeout for ticket #${id}`,
        body: {
          ticket_id: id,
          ...repForm,
          final_status: effectiveFinalStatus,
          date_completed: autoDateCompleted,
          repair_images: repairPhotos,
          vendors: filledVendors.map(r => ({ vendor: r.vendor, cost: (r.pending || !r.cost) ? null : parseFloat(r.cost) })),
          // "No Vendor Cost" records an explicit $0 so the closeout reads as a
          // confirmed zero rather than a blank/missing total.
          ...(noVendorCost ? { total_repair_cost: 0 } : {}),
          created_by: userName,
          current_user_email: userEmail,
          assigned_foreman: dispatch.maintenance_foreman || dispatch.production_foreman || null,
          production_foreman: dispatch.production_foreman || null,
          // Idempotency + conflict guard — see saveDispatch comment above.
          client_request_id: newRequestId(),
          client_updated_at: loadedTs,
        },
      })
      if (result.status === 412) {
        toast.error('This ticket was changed by someone else. Reloading to show the latest version — your closeout wasn\'t saved.', { duration: 7000 })
        await refreshData()
        return
      }
      if (!result.ok) {
        toast.error(`Failed to save: ${result.error || 'unknown error'}`, { duration: 8000 })
        return
      }
      const hdr = ((data?.ticket as Record<string, unknown>)?.Well || (data?.ticket as Record<string, unknown>)?.Facility || `Ticket #${id}`) as string
      const CLOSED_STATUSES = new Set(['Repaired - Returned to Service', 'No Action - Returned to Service', 'Decommissioned / Retired'])
      if (result.queued) {
        toast.message(`Saved offline — ${hdr} will sync when you\'re back online.`, { duration: 5000 })
      } else if (effectiveFinalStatus === 'Repaired - Awaiting Final Cost') {
        toast.info(`${hdr} - Awaiting Cost`, { duration: 5000 })
      } else if (CLOSED_STATUSES.has(effectiveFinalStatus)) {
        toast.success(`${hdr} is Closed`, { duration: 5000 })
      } else if (effectiveFinalStatus.toLowerCase().startsWith('backlog')) {
        toast.warning(`${hdr} is Backlogged`, { duration: 5000 })
      } else {
        toast.success(`${hdr} - Updated`, { duration: 5000 })
      }
      returnToList()
    } finally { setSaving(false) }
  }

  // Snapshot the ticket into deleted_tickets and cascade-delete it + its
  // children. Server re-validates the caller's identity and role from the
  // session cookie, so we don't worry about client-side spoofing here.
  // Always online — no outbox path — to avoid orphan deletes mid-sync.
  async function deleteTicket() {
    const reason = deleteReason.trim()
    if (!reason) {
      toast.error('Please enter a reason for deleting this ticket.', { duration: 5000 })
      return
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      toast.error('You\'re offline. Reconnect to delete this ticket.', { duration: 6000 })
      return
    }
    setDeletingTicket(true)
    try {
      const res = await fetch(`/api/tickets/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error || 'Failed to delete ticket.', { duration: 7000 })
        return
      }
      toast.success(`Ticket #${id} deleted.`, { duration: 5000 })
      returnToList()
    } catch (err) {
      console.error('Delete ticket error:', err)
      toast.error('Failed to delete ticket.', { duration: 7000 })
    } finally {
      setDeletingTicket(false)
      setShowDeleteModal(false)
    }
  }

  const TABS: Tab[] = ['Summary', 'Initial Report', 'Dispatch', 'Repairs / Closeout']

  return (
    <div className="flex flex-col min-h-screen">
      {/* Header */}
      <div className="page-header">
        <button onClick={() => router.back()} className="p-1 -ml-1">
          <ArrowLeft size={20} className="text-gray-700" />
        </button>
        <h1 className="page-title">Maintenance Ticket #{id}</h1>
        {canDelete && (
          <button
            onClick={() => { setDeleteReason(''); setShowDeleteModal(true) }}
            className="ml-auto -mr-1 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 hover:text-red-700 hover:border-red-300 transition-colors text-sm font-semibold"
            title="Delete ticket"
            aria-label="Delete ticket"
          >
            <Trash2 size={16} />
            <span>Delete</span>
          </button>
        )}
      </div>

      {/* Workflow tabs */}
      <div className="px-4 pt-3 pb-2 border-b border-gray-100 lg:px-32">
        <p className="text-xs text-gray-500 mb-2">Maintenance Workflow Selection</p>
        <div className="flex gap-1 bg-gray-100 p-1 rounded-lg">
          {TABS.filter(t => {
            if (t !== 'Repairs / Closeout') return true
            const status = optimisticStatus.toLowerCase()
            const hasEstCost = (ticket.Estimate_Cost != null && ticket.Estimate_Cost !== '') || (dispatch.Estimate_Cost != null && dispatch.Estimate_Cost !== '') || hasOptimisticEstCost
            return ['in progress', 'closed', 'backlogged', 'awaiting cost'].includes(status) && hasEstCost
          }).map(t => (
            <button
              key={t}
              onClick={() => {
                if (t === tab) return
                if (data) initForms(data)
                setTab(t)
              }}
              className={`workflow-tab ${tab === t ? 'active' : ''}`}
            >
              {t}
            </button>
          ))}
        </div>
        {(() => {
          const status = optimisticStatus.toLowerCase()
          const eligibleStatus = ['in progress', 'closed', 'backlogged', 'awaiting cost'].includes(status)
          const hasEstCost = (ticket.Estimate_Cost != null && ticket.Estimate_Cost !== '') || (dispatch.Estimate_Cost != null && dispatch.Estimate_Cost !== '') || hasOptimisticEstCost
          if (status === 'open') return (
            <p className="text-xs text-blue-600 mt-2">
              Ticket must be dispatched to view the Repairs / Closeout tab.
            </p>
          )
          if (eligibleStatus && !hasEstCost) return (
            <p className="text-xs text-amber-600 mt-2">
              Add an Estimated Cost in the Dispatch tab to unlock the Repairs / Closeout tab.
            </p>
          )
          return null
        })()}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-4 lg:px-32">

        {/* ======== SUMMARY TAB ======== */}
        {tab === 'Summary' && (
          <div className="space-y-4">
            {/* Ticket header info */}
            <div>
              <p className="text-xs text-gray-500 mb-0.5">{ticket.Department as string}</p>
              <h2 className="text-xl font-bold text-gray-900">{(ticket.Well || ticket.Facility) as string}</h2>
              <p className="text-sm text-gray-500">{formatDate(ticket.Issue_Date as string)}</p>
            </div>

            {/* Issue photo */}
            {Array.isArray(ticket.Issue_Photos) && ticket.Issue_Photos.length > 0 && (
              <div>
                <p className="text-xs text-gray-400 text-center mb-1">Click to view</p>
                <div
                  className="relative w-full h-52 rounded-xl overflow-hidden cursor-pointer"
                  onClick={() => router.push(`/maintenance/${id}/issue-photos`)}
                >
                  <PhotoImg url={(ticket.Issue_Photos as string[])[0]} alt="Issue" className="w-full h-full object-cover" />
                  {(ticket.Issue_Photos as string[]).length > 1 && (
                    <div className="absolute top-2 right-2 flex items-center gap-1 px-2 py-1 bg-black/60 text-white text-xs font-medium rounded-full backdrop-blur-sm">
                      <Camera size={12} />
                      <span>{(ticket.Issue_Photos as string[]).length}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Expand All toggle */}
            <div className="flex justify-end mb-2">
              <button
                onClick={() => setExpandAll(v => !v)}
                className="text-xs font-medium text-[#1B2E6B] underline underline-offset-2"
              >
                {expandAll ? 'Collapse All' : 'Expand All'}
              </button>
            </div>

            {/* Accordion sections */}
            <Accordion title="Maintenance Location Details" forceOpen={expandAll}>
              <div>
                {[
                  ['Submission Date', formatDate(ticket.Issue_Date as string)],
                  ['Submitted by', ticket.Created_by_Name],
                  ['Asset', ticket.Asset],
                  ['Area', ticket.Area],
                  ['Field', ticket.Field],
                  ['Route', ticket.Route],
                  ['Location Type', ticket.Location_Type],
                  ticket.Location_Type === 'Well' ? ['Well', ticket.Well]
                    : ticket.Location_Type === 'Compressor Station' ? ['Compressor Station', ticket.Facility]
                    : ticket.Location_Type === 'Midstream Master Meters' ? ['Master Meters', ticket.Facility]
                    : ['Facility', ticket.Facility],
                ].map(([label, value]) => (
                  <div key={label as string} className="detail-row">
                    <span className="detail-label">{label as string}</span>
                    <span className="detail-value">{(value || '—') as string}</span>
                  </div>
                ))}
              </div>
            </Accordion>

            {(ticket.Location_Type === 'Well' || hasWellTest(ticket)) && (
              <Accordion title="Well Test" forceOpen={expandAll}>
                <div>
                  {wellTestRows(ticket).map(([label, value]) => (
                    <div key={label} className="detail-row">
                      <span className="detail-label">{label}</span>
                      <span className="detail-value">{value}</span>
                    </div>
                  ))}
                </div>
              </Accordion>
            )}

            <Accordion title="Equipment Details" forceOpen={expandAll}>
              <div>
                {[
                  ['Equipment Type', ticket.Equipment_Type],
                  ['Equipment', ticket.Equipment],
                ].map(([label, value]) => (
                  <div key={label as string} className="detail-row">
                    <span className="detail-label">{label as string}</span>
                    <span className="detail-value">{(value || '—') as string}</span>
                  </div>
                ))}
              </div>
            </Accordion>

            <Accordion title="Issue Details" forceOpen={expandAll}>
              <div>
                {[
                  ['Department', ticket.Department],
                  ['Issue Description', ticket.Issue_Description],
                  ['Troubleshooting Conducted', ticket.Troubleshooting_Conducted],
                ].map(([label, value]) => (
                  <div key={label as string} className="detail-row">
                    <span className="detail-label">{label as string}</span>
                    <span className="detail-value">{(value || '—') as string}</span>
                  </div>
                ))}
              </div>
            </Accordion>

            {!!dispatch.ticket_id && <Accordion title="Dispatch Details" forceOpen={expandAll}>
              <div>
                {[
                  ['Work Order Decision', dispatch.work_order_decision],
                  ['Estimated Cost', (dispatch.Estimate_Cost ?? ticket.Estimate_Cost) != null ? `$${dispatch.Estimate_Cost ?? ticket.Estimate_Cost}` : null],
                  ...(dispatch.self_dispatch_assignee ? [['Self Dispatch Assignee', dispatch.self_dispatch_assignee]] : []),
                  ...(!dispatch.self_dispatch_assignee ? [['Assigned Foreman', dispatch.maintenance_foreman]] : []),
                  ...(!dispatch.self_dispatch_assignee && dispatch.production_foreman && dispatch.maintenance_foreman ? [['Additional Assignee', dispatch.production_foreman]] : []),
                  ['Date Assigned', formatDate(dispatch.date_assigned as string)],
                ].map(([label, value]) => (
                  <div key={label as string} className="detail-row">
                    <span className="detail-label">{label as string}</span>
                    <span className="detail-value">{(value || '—') as string}</span>
                  </div>
                ))}
              </div>
            </Accordion>}

            {!!repairs.ticket_id && <Accordion title="Repairs / Closeout Details" forceOpen={expandAll}>
              <div>
                {!!(repairs.repair_images && (repairs.repair_images as string[]).length > 0) && (
                  <div className="mb-3">
                    <p className="text-xs text-gray-400 text-center mb-1">Click to view</p>
                    <div
                      className="relative w-full h-48 rounded-xl overflow-hidden cursor-pointer"
                      onClick={() => router.push(`/maintenance/${id}/repair-images`)}
                    >
                      <PhotoImg url={(repairs.repair_images as string[])[0]} alt="Repair" className="w-full h-full object-cover" />
                      {(repairs.repair_images as string[]).length > 1 && (
                        <div className="absolute top-2 right-2 flex items-center gap-1 px-2 py-1 bg-black/60 text-white text-xs font-medium rounded-full backdrop-blur-sm">
                          <Camera size={12} />
                          <span>{(repairs.repair_images as string[]).length}</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {[
                  ['Final Status', repairs.final_status],
                  ['Start Date', formatDateShort(repairs.start_date as string)],
                  ['Work Order Type', repairs.Work_Order_Type],
                  ...(String(repairs.Work_Order_Type || '').startsWith('AFE') || repairs.AFE_Number || repairs.Job_Category || repairs.Job_Type_Primary
                    ? [
                        ['AFE Number', repairs.AFE_Number] as [string, unknown],
                        ['Job Category', repairs.Job_Category] as [string, unknown],
                        ['Job Type Primary', repairs.Job_Type_Primary] as [string, unknown],
                      ]
                    : []),
                  ['Priority of Issue', repairs.Priority_of_Issue],
                  ['Repair Details', repairs.repair_details],
                ].map(([label, value]) => (
                  <div key={label as string} className="detail-row">
                    <span className="detail-label">{label as string}</span>
                    <span className="detail-value">{(value || '—') as string}</span>
                  </div>
                ))}
                {(() => {
                  const pairs: [string, string][] = [
                    ['vendor', 'vendor_cost'],
                    ['vendor_2', 'vendor_cost_2'],
                    ['vendor_3', 'vendor_cost_3'],
                    ['vendor_4', 'vendor_cost_4'],
                    ['vendor_5', 'vendor_cost_5'],
                    ['vendor_6', 'vendor_cost_6'],
                    ['vendor_7', 'vendor_cost_7'],
                  ]
                  const rows = pairs.filter(([vk]) => vendorData[vk])
                  if (rows.length === 0) return (
                    <div className="detail-row">
                      <span className="detail-label">Vendor</span>
                      <span className="detail-value">—</span>
                    </div>
                  )
                  return rows.map(([vk, ck], i) => (
                    <div key={vk} className="detail-row">
                      <span className="detail-label">{i === 0 ? 'Vendor' : `Vendor ${i + 1}`}</span>
                      <span className="detail-value">
                        {vendorData[vk] as string}
                        {rows.length > 1 && vendorData[ck] ? ` — $${vendorData[ck]}` : ''}
                      </span>
                    </div>
                  ))
                })()}
                {[
                  ['Total Repair Cost', vendorData.total_cost != null ? `$${vendorData.total_cost}` : repairs.total_repair_cost != null ? `$${repairs.total_repair_cost}` : '—'],
                  ['Date Completed', repairs.date_completed ? formatDateShort(repairs.date_completed as string) : '—'],
                ].map(([label, value]) => (
                  <div key={label as string} className="detail-row">
                    <span className="detail-label">{label as string}</span>
                    <span className="detail-value">{(value || '—') as string}</span>
                  </div>
                ))}
              </div>
            </Accordion>}
          </div>
        )}

        {/* ======== INITIAL REPORT TAB ======== */}
        {tab === 'Initial Report' && (
          <div className="space-y-5">
            <h2 className="text-xl font-bold text-gray-900 text-center">Submission Details</h2>

            {/* Department */}
            <FilterSelect
              label="Department"
              value={irForm.Department as string}
              options={[...DEPARTMENTS]}
              placeholder="Select a department"
              placeholderValue=""
              disabled={isReadOnly}
              onChange={v => setIr('Department', v)}
            />

            {/* Location Type */}
            <FilterSelect
              label="Location Type"
              value={irForm.Location_Type as string}
              options={(() => {
                // Narrow to the options that have data for this ticket's asset,
                // but always keep the ticket's current type selectable (a legacy
                // ticket may carry a type the asset wouldn't otherwise offer).
                const avail = locationTypesForAsset(irForm.Asset as string, wfData, userAssets)
                const cur = irForm.Location_Type as string
                return cur && !avail.includes(cur) ? [...avail, cur] : avail
              })()}
              placeholder="Select a location type"
              placeholderValue=""
              disabled={isReadOnly || (lockedToFacility && (irForm.Asset as string) !== COMPRESSOR_STATION_ASSET && !userAssets.includes(COMPRESSOR_STATION_ASSET) && userAssets.length > 0 && (irForm.Location_Type === '' || irForm.Location_Type === 'Facility'))}
              onChange={v => { setIr('Location_Type', v); setIr('Well', ''); setIr('Facility', '') }}
            />

            {irForm.Location_Type && (
              <LocationDropdowns
                locationType={irForm.Location_Type as LocationType}
                initialValues={{
                  asset: irForm.Asset as string,
                  field: irForm.Field as string,
                  well: irForm.Well as string,
                  facility: irForm.Facility as string,
                }}
                userAssets={userAssets}
                disabled={isReadOnly}
                onChange={({ asset, field, well, facility, area, route }) => {
                  setIrForm(f => ({
                    ...f, Asset: asset, Field: field, Well: well, Facility: facility, Area: area, Route: route,
                    // A well test belongs to the well it was taken on — never
                    // carry the old well's rates over to a different well.
                    ...(well !== f.Well
                      ? { Well_Test_Oil_Rate: '', Well_Test_Gas_Rate: '', Well_Test_Water_Rate: '', Well_Test_Date: '', Well_Production_Status: '' }
                      : {}),
                  }))
                }}
              />
            )}

            {/* Well Test — wells only */}
            {irForm.Location_Type === 'Well' && (
              <WellTestFields
                values={{
                  oil: (irForm.Well_Test_Oil_Rate as string) || '',
                  gas: (irForm.Well_Test_Gas_Rate as string) || '',
                  water: (irForm.Well_Test_Water_Rate as string) || '',
                  date: (irForm.Well_Test_Date as string) || '',
                  status: (irForm.Well_Production_Status as string) || '',
                }}
                disabled={isReadOnly}
                hint={irForm.Well !== (ticket.Well || '')
                  ? 'The well changed, so the previous well test was cleared. Enter the daily rates and production status for this well.'
                  : 'Daily rates from the well test.'}
                onChange={patch => setIrForm(f => ({
                  ...f,
                  ...(patch.oil !== undefined ? { Well_Test_Oil_Rate: patch.oil } : {}),
                  ...(patch.gas !== undefined ? { Well_Test_Gas_Rate: patch.gas } : {}),
                  ...(patch.water !== undefined ? { Well_Test_Water_Rate: patch.water } : {}),
                  ...(patch.date !== undefined ? { Well_Test_Date: patch.date } : {}),
                  ...(patch.status !== undefined ? { Well_Production_Status: patch.status } : {}),
                }))}
              />
            )}

            {/* Problem Equipment */}
            <div>
              <h3 className="text-lg font-bold text-gray-900 mb-4">Problem Equipment</h3>
              <div className="space-y-4">
                <FilterSelect
                  label="Select an Equipment Type"
                  value={irForm.Equipment_Type as string}
                  options={equipmentTypes.map(et => et.equipment_type)}
                  placeholder="Select Equipment Type"
                  placeholderValue=""
                  disabled={isReadOnly}
                  onChange={v => { setIr('Equipment_Type', v); setIr('Equipment', '') }}
                />
                <FilterSelect
                  label="Equipment"
                  value={irForm.Equipment as string}
                  options={equipment.map(eq => eq.equip_name)}
                  placeholder="Select Equipment"
                  placeholderValue=""
                  disabled={isReadOnly}
                  onChange={v => setIr('Equipment', v)}
                />
              </div>
            </div>

            {/* Issue Details */}
            <div>
              <h3 className="text-lg font-bold text-gray-900 mb-4">Issue Details</h3>
              <div className="space-y-4">
                <div>
                  <label className="form-label">Issue Description / Scope & Cost</label>
                  <textarea className="form-textarea" value={irForm.Issue_Description as string} onChange={e => setIr('Issue_Description', e.target.value)} disabled={isReadOnly} />
                </div>
                <div>
                  <label className="form-label">Troubleshooting Conducted</label>
                  <textarea className="form-textarea" placeholder="Detail anything you have done to repair or restart the equipment and if it was successful or not" value={irForm.Troubleshooting_Conducted as string} onChange={e => setIr('Troubleshooting_Conducted', e.target.value)} disabled={isReadOnly} />
                </div>
                {ticket.Self_Dispatch_Assignee ? (
                  <div>
                    <label className="form-label">Self Dispatch Assignee</label>
                    <input
                      type="text"
                      className="form-input opacity-60 cursor-not-allowed"
                      disabled
                      value={String(ticket.Self_Dispatch_Assignee).trim().split(/\s+/).map((s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()).join(' ')}
                    />
                  </div>
                ) : (
                  <FilterSelect
                    label="Initial Assigned Foreman"
                    value={irForm.assigned_foreman as string}
                    options={employees.map(emp => emp.name)}
                    placeholder="Select Foreman"
                    placeholderValue=""
                    disabled={!canSetInitialForeman}
                    onChange={v => setIr('assigned_foreman', v)}
                  />
                )}
                {/* Issue Photos */}
                <div>
                  <label className="form-label">Issue Photos</label>
                  <div
                    className={`form-input flex items-center justify-between ${isReadOnly ? 'opacity-50 cursor-not-allowed pointer-events-none' : `cursor-pointer ${uploadingPhotos ? 'opacity-50 pointer-events-none' : ''}`}`}
                    onClick={() => !isReadOnly && document.getElementById('ir-photo-input')?.click()}
                  >
                    <span className="text-gray-400">{uploadingPhotos ? 'Uploading…' : 'Attach an image'}</span>
                    <Camera size={20} className="text-gray-400" />
                  </div>
                  <input
                    id="ir-photo-input"
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={async (e) => {
                      const files = Array.from(e.target.files || [])
                      if (!files.length) return
                      setUploadingPhotos(true)
                      try {
                        const urls = await Promise.all(files.map(file => uploadPhoto(file)))
                        setIrPhotos(prev => [...prev, ...urls])
                      } catch {
                        toast.error('Failed to upload photo. Please try again.')
                      } finally {
                        setUploadingPhotos(false)
                      }
                    }}
                  />
                  {irPhotos.length > 0 && (
                    <div className="flex gap-2 mt-2 flex-wrap">
                      {irPhotos.map((url, i) => (
                        <div key={i} className="relative">
                          <PhotoImg
                            url={url}
                            alt="Issue photo"
                            className="w-20 h-20 object-cover rounded-lg cursor-pointer"
                            onClick={() => setPreviewUrl(url)}
                          />
                          <button
                            type="button"
                            onClick={() => !isReadOnly && setDeletePhotoIdx(i)}
                            disabled={isReadOnly}
                            className="absolute -top-1.5 -right-1.5 bg-gray-900 text-white rounded-full w-5 h-5 flex items-center justify-center shadow"
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  <label className="form-label mb-0">Self Dispatch?</label>
                  <button
                    type="button"
                    disabled
                    className={`w-12 h-6 rounded-full transition-colors opacity-60 cursor-not-allowed ${irForm.Self_Dispatch ? 'bg-[#1B2E6B]' : 'bg-gray-300'}`}
                  >
                    <span className={`block w-5 h-5 bg-white rounded-full shadow transition-transform mx-0.5 ${irForm.Self_Dispatch ? 'translate-x-6' : 'translate-x-0'}`} />
                  </button>
                </div>

                {irForm.Self_Dispatch && (
                  <div>
                    <label className="form-label">Estimated Cost</label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        className="form-input pl-7"
                        placeholder="Enter Value"
                        value={irForm.Estimate_Cost as string}
                        onChange={e => {
                          const val = e.target.value
                          if (val === '' || /^\d*\.?\d*$/.test(val)) setIr('Estimate_Cost', val)
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {(!isReadOnly || canSetInitialForeman) && (
              <button
                className="btn-primary"
                onClick={canSetInitialForeman && isReadOnly ? saveBackfilledForeman : saveInitialReport}
                disabled={saving}
              >
                {saving
                  ? (canSetInitialForeman && isReadOnly ? 'Assigning…' : 'Updating…')
                  : (canSetInitialForeman && isReadOnly ? 'Assign Foreman' : 'Update')}
              </button>
            )}
          </div>
        )}

        {/* Delete ticket confirmation modal */}
        {showDeleteModal && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4">
            <div className="bg-white rounded-2xl w-full max-w-sm p-6 space-y-4">
              <h3 className="text-lg font-bold text-gray-900">Delete Ticket #{id}?</h3>
              <p className="text-sm text-gray-500">
                This will move the ticket and its history out of the active workorder list. The action cannot be undone from the app.
              </p>
              <div>
                <label className="form-label">Reason for deletion (required)</label>
                <textarea
                  className="form-textarea"
                  placeholder="Why are you deleting this ticket?"
                  value={deleteReason}
                  onChange={e => setDeleteReason(e.target.value)}
                  disabled={deletingTicket}
                  rows={3}
                />
              </div>
              <button
                type="button"
                className="w-full py-3 rounded-xl bg-red-600 text-white font-semibold disabled:opacity-50"
                onClick={deleteTicket}
                disabled={deletingTicket || !deleteReason.trim()}
              >
                {deletingTicket ? 'Deleting…' : 'Delete Ticket'}
              </button>
              <button
                type="button"
                className="w-full py-3 rounded-xl border border-gray-200 text-gray-700 font-semibold disabled:opacity-50"
                onClick={() => setShowDeleteModal(false)}
                disabled={deletingTicket}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Delete photo confirmation modal */}
        {deletePhotoIdx !== null && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-end justify-center p-4">
            <div className="bg-white rounded-2xl w-full max-w-sm p-6 space-y-3">
              <h3 className="text-lg font-bold text-gray-900">Delete Photo?</h3>
              <p className="text-sm text-gray-500">This action cannot be undone.</p>
              <button
                type="button"
                className="w-full py-3 rounded-xl bg-gray-900 text-white font-semibold"
                onClick={async () => {
                  const url = irPhotos[deletePhotoIdx!]
                  const updated = irPhotos.filter((_, j) => j !== deletePhotoIdx)
                  setIrPhotos(updated)
                  setDeletePhotoIdx(null)
                  if (isPhotoRef(url)) {
                    // Photo never made it to Supabase yet — just drop the IDB blob.
                    await deletePhoto(refToId(url))
                  } else {
                    await fetch('/api/upload', {
                      method: 'DELETE',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ url }),
                    }).catch(err => console.error('Storage delete failed:', err))
                  }
                  await queuedMutate(`/api/tickets/${id}`, {
                    method: 'PATCH',
                    description: `Remove photo from ticket #${id}`,
                    body: { Issue_Photos: updated },
                  })
                }}
              >
                Delete
              </button>
              <button
                type="button"
                className="w-full py-3 rounded-xl border border-gray-200 text-gray-700 font-semibold"
                onClick={() => setDeletePhotoIdx(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Repair photo delete confirmation modal */}
        {deleteRepairPhotoIdx !== null && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-end justify-center p-4">
            <div className="bg-white rounded-2xl w-full max-w-sm p-6 space-y-3">
              <h3 className="text-lg font-bold text-gray-900">Delete Photo?</h3>
              <p className="text-sm text-gray-500">This action cannot be undone.</p>
              <button
                type="button"
                className="w-full py-3 rounded-xl bg-gray-900 text-white font-semibold"
                onClick={async () => {
                  const url = repairPhotos[deleteRepairPhotoIdx!]
                  const updated = repairPhotos.filter((_, j) => j !== deleteRepairPhotoIdx)
                  setRepairPhotos(updated)
                  setDeleteRepairPhotoIdx(null)
                  if (isPhotoRef(url)) {
                    await deletePhoto(refToId(url))
                  } else {
                    await fetch('/api/upload', {
                      method: 'DELETE',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ url }),
                    }).catch(err => console.error('Storage delete failed:', err))
                  }
                  await queuedMutate('/api/repairs', {
                    method: 'PATCH',
                    description: `Remove repair photo from ticket #${id}`,
                    body: { ticket_id: id, repair_images: updated },
                  })
                }}
              >
                Delete
              </button>
              <button
                type="button"
                className="w-full py-3 rounded-xl border border-gray-200 text-gray-700 font-semibold"
                onClick={() => setDeleteRepairPhotoIdx(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Full-screen photo preview modal */}
        {previewUrl && (
          <div
            className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
            onClick={() => setPreviewUrl(null)}
          >
            <button
              type="button"
              className="absolute top-4 right-4 text-white bg-black/50 rounded-full p-1"
              onClick={() => setPreviewUrl(null)}
            >
              <X size={24} />
            </button>
            <PhotoImg
              url={previewUrl}
              alt="Preview"
              className="max-w-full max-h-full rounded-lg object-contain"
              onClick={e => e.stopPropagation()}
            />
          </div>
        )}

        {/* ======== DISPATCH TAB ======== */}
        {tab === 'Dispatch' && (
          <div className="space-y-5">
            <div>
              <p className="text-xs text-gray-500">{ticket.Department as string}</p>
              <h2 className="text-xl font-bold text-gray-900">{(ticket.Well || ticket.Facility) as string}</h2>
              <p className="text-sm text-gray-500">{formatDate(ticket.Issue_Date as string)}</p>
            </div>

            {optimistic.pendingDispatch && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 flex items-center gap-2">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-white text-blue-700 text-[10px] font-medium border border-blue-100">
                  Syncing
                </span>
                Dispatch saved offline — will sync when you&apos;re back online.
              </div>
            )}

            <div className="border-t border-gray-200 pt-4">
              <h3 className="text-lg font-bold text-gray-900 mb-4">Task Assignment</h3>
              <div className="space-y-4">
                <FilterSelect
                  label="Work Order Decision"
                  value={dispForm.work_order_decision as string}
                  options={[...WORK_ORDER_DECISIONS]}
                  placeholder="Select Decision"
                  placeholderValue=""
                  required
                  disabled={isReadOnly}
                  onChange={v => setDisp('work_order_decision', v)}
                />

                <div>
                  <label className="form-label form-label-required">Estimated Cost</label>
                  <div className="relative">
                    <span className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                    <input type="text" inputMode="decimal" className={`form-input pl-8 ${!dispForm.Estimate_Cost && !isReadOnly ? 'border-red-400 ring-1 ring-red-400' : ''}`} placeholder="Enter amount" value={dispForm.Estimate_Cost as string} onChange={e => { const v = e.target.value; if (v === '' || /^\d*\.?\d*$/.test(v)) setDisp('Estimate_Cost', v) }} disabled={isReadOnly} />
                  </div>
                </div>

                {!!ticket.Self_Dispatch_Assignee && (
                  <div>
                    <label className="form-label">Self Dispatch Assignee</label>
                    <input
                      type="text"
                      className="form-input opacity-60 cursor-not-allowed"
                      disabled
                      value={String(ticket.Self_Dispatch_Assignee).trim().split(/\s+/).map((s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()).join(' ')}
                    />
                  </div>
                )}

                {dispForm.work_order_decision !== 'Backlog - Uneconomic / Awaiting Part' && !ticket.Self_Dispatch_Assignee && (
                  <>
                    <FilterSelect
                      label="Assigned Foreman"
                      value={dispForm.assigned_foreman as string}
                      options={employees.map(emp => emp.name)}
                      placeholder="Select Foreman"
                      placeholderValue=""
                      allowClear
                      disabled={isReadOnly}
                      onChange={v => setDisp('assigned_foreman', v)}
                    />

                    <FilterSelect
                      label="Additional Assignee"
                      value={dispForm.additional_assignee as string}
                      options={employees.map(emp => emp.name)}
                      placeholder="Select Employee"
                      placeholderValue=""
                      allowClear
                      disabled={isReadOnly}
                      onChange={v => setDisp('additional_assignee', v)}
                    />
                  </>
                )}

                {dispForm.work_order_decision !== 'Backlog - Uneconomic / Awaiting Part' && (
                  <div>
                    <label className="form-label">Date Assigned</label>
                    <div className="relative">
                      <input
                        type="datetime-local"
                        className="form-input"
                        value={dispForm.date_assigned ? (dispForm.date_assigned as string).slice(0, 16) : ''}
                        onChange={e => setDisp('date_assigned', e.target.value)}
                        disabled={isReadOnly}
                      />
                    </div>
                  </div>
                )}

                {!isReadOnly && (
                  <button
                    className="btn-primary"
                    onClick={saveDispatch}
                    disabled={saving || !dispForm.work_order_decision || (dispForm.work_order_decision !== 'Backlog - Uneconomic / Awaiting Part' && dispForm.Estimate_Cost === '')}
                  >
                    {saving ? 'Dispatching…' : 'Dispatch'}
                  </button>
                )}
              </div>
            </div>

            <CommentsSection
              comments={comments as never}
              ticketId={id}
              userName={userName || ''}
              userEmail={userEmail || ''}
              onRefresh={refreshData}
            />
          </div>
        )}

        {/* ======== REPAIRS / CLOSEOUT TAB ======== */}
        {tab === 'Repairs / Closeout' && (
          <div className="space-y-5">
            <div>
              <p className="text-xs text-gray-500">{ticket.Department as string}</p>
              <h2 className="text-xl font-bold text-gray-900">{(ticket.Well || ticket.Facility) as string}</h2>
              <p className="text-sm text-gray-500">{formatDate(ticket.Issue_Date as string)}</p>
            </div>

            {optimistic.pendingRepairs && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 flex items-center gap-2">
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-white text-blue-700 text-[10px] font-medium border border-blue-100">
                  Syncing
                </span>
                Closeout saved offline — will sync when you&apos;re back online.
              </div>
            )}

            <div className="border-t border-gray-200 pt-4 space-y-4">
              <h3 className="text-lg font-bold text-gray-900">Final Status and Closeout</h3>
              <FilterSelect
                label="Final Status"
                value={repForm.final_status as string}
                options={[...FINAL_STATUSES]}
                placeholder="Select a status"
                placeholderValue=""
                required
                disabled={isReadOnly}
                onChange={v => setRep('final_status', v)}
              />
            </div>

            <div className="space-y-4">
              <h3 className="text-lg font-bold text-gray-900">Repairs</h3>

              <div>
                <label className="form-label">Start Date</label>
                <input
                  type="datetime-local"
                  className="form-input"
                  value={utcToLocalInput(repForm.start_date as string | null | undefined)}
                  onChange={e => setRep('start_date', localInputToUtc(e.target.value) ?? '')}
                  disabled={isReadOnly}
                />
              </div>

              <FilterSelect
                label="Work Order Type"
                value={repForm.Work_Order_Type as string}
                options={['AFE - Workover', 'AFE - Capital', 'LOE']}
                placeholder="Select Work Order Type"
                placeholderValue=""
                required
                disabled={isReadOnly}
                onChange={v => {
                  setRep('Work_Order_Type', v)
                  if (!v.startsWith('AFE')) {
                    setRep('AFE_Number', '')
                    setRep('Job_Category', '')
                    setRep('Job_Type_Primary', '')
                  }
                }}
              />

              {String(repForm.Work_Order_Type || '').startsWith('AFE') && (() => {
                const unitId = ticket.Well_UNITID as string | undefined
                const wellAfeNumbers = wellAfes?.map(w => w.number) ?? null
                const wellScopeLoading = !!unitId && (wellAfes === null || afesAll.length === 0)
                const scoped = !!unitId && wellAfeNumbers !== null && wellAfeNumbers.length > 0
                const visibleAfes = wellScopeLoading
                  ? []
                  : scoped
                    ? afesAll.filter(a => wellAfeNumbers!.includes(a.number))
                    : afes
                const afeOptions = visibleAfes.map(a => `${a.number} — ${a.description}`)
                const currentNumber = String(repForm.AFE_Number || '')
                const match = [...afes, ...afesAll].find(a => a.number === currentNumber)
                const currentLabel = match ? `${match.number} — ${match.description}` : currentNumber
                const loading = wellScopeLoading || (scoped ? afesAll.length === 0 : afes.length === 0)
                const jobCategory = String(repForm.Job_Category || '')
                const jobTypePrimary = String(repForm.Job_Type_Primary || '')
                return (
                  <>
                    <div>
                      <FilterSelect
                        label="AFE Number"
                        value={currentLabel}
                        options={afeOptions}
                        placeholder={loading ? 'Loading AFEs…' : 'Select AFE'}
                        placeholderValue=""
                        required
                        allowClear
                        onChange={v => {
                          const picked = v.split(' — ')[0] || ''
                          setRep('AFE_Number', picked)
                          const w = wellAfes?.find(w => w.number === picked)
                          setRep('Job_Category', w?.jobCategory ?? '')
                          setRep('Job_Type_Primary', w?.jobTypePrimary ?? '')
                        }}
                        disabled={isReadOnly || loading}
                      />
                      {scoped && (
                        <p className="text-xs text-gray-500 mt-1">
                          Showing {visibleAfes.length} AFE{visibleAfes.length === 1 ? '' : 's'} tied to this well
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="form-label">Job Category</label>
                      <input
                        type="text"
                        className="form-input"
                        value={jobCategory}
                        placeholder={currentNumber ? '—' : 'Select an AFE first'}
                        readOnly
                        disabled
                      />
                    </div>
                    <div>
                      <label className="form-label">Job Type Primary</label>
                      <input
                        type="text"
                        className="form-input"
                        value={jobTypePrimary}
                        placeholder={currentNumber ? '—' : 'Select an AFE first'}
                        readOnly
                        disabled
                      />
                    </div>
                  </>
                )
              })()}

              {/* Priority pill selector */}
              <div>
                <label className="form-label">Priority of Issue</label>
                <div className="grid grid-cols-4 gap-1 lg:gap-1.5 p-1 lg:p-1.5 bg-gray-100 rounded-xl">
                  {PRIORITY_OPTIONS.map(p => {
                    const selected = repForm.Priority_of_Issue === p
                    return (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setRep('Priority_of_Issue', p)}
                        disabled={isReadOnly}
                        className={`px-1 lg:px-3 py-2 lg:py-2.5 rounded-lg text-[11px] lg:text-xs font-medium whitespace-nowrap transition-all ${
                          selected
                            ? 'bg-[#1B2E6B] text-white shadow-sm'
                            : 'text-gray-700 hover:bg-white/70'
                        } ${isReadOnly ? 'opacity-60 cursor-not-allowed' : ''}`}
                      >
                        {p}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div>
                <label className="form-label form-label-required">Repair Details</label>
                <textarea className="form-textarea" placeholder="Enter details" value={repForm.repair_details as string} onChange={e => setRep('repair_details', e.target.value)} disabled={isReadOnly} />
              </div>

              {/* Repair Images */}
              <div>
                <label className="form-label">Repair Images</label>
                <div
                  className={`form-input flex items-center justify-between ${isReadOnly ? 'opacity-50 cursor-not-allowed pointer-events-none' : `cursor-pointer ${uploadingRepairPhotos ? 'opacity-50 pointer-events-none' : ''}`}`}
                  onClick={() => !isReadOnly && document.getElementById('repair-photo-input')?.click()}
                >
                  <span className="text-gray-400">{uploadingRepairPhotos ? 'Uploading…' : 'Attach an image'}</span>
                  <Camera size={20} className="text-gray-400" />
                </div>
                <input
                  id="repair-photo-input"
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={async (e) => {
                    const files = Array.from(e.target.files || [])
                    if (!files.length) return
                    setUploadingRepairPhotos(true)
                    try {
                      const urls = await Promise.all(files.map(file => uploadPhoto(file)))
                      setRepairPhotos(prev => [...prev, ...urls])
                    } catch {
                      toast.error('Failed to upload photo. Please try again.')
                    } finally {
                      setUploadingRepairPhotos(false)
                    }
                  }}
                />
                {repairPhotos.length > 0 && (
                  <div className="flex gap-2 mt-2 flex-wrap">
                    {repairPhotos.map((url, i) => (
                      <div key={i} className="relative">
                        <PhotoImg
                          url={url}
                          alt="Repair photo"
                          className="w-20 h-20 object-cover rounded-lg cursor-pointer"
                          onClick={() => setPreviewUrl(url)}
                        />
                        <button
                          type="button"
                          onClick={() => !isReadOnly && setDeleteRepairPhotoIdx(i)}
                          disabled={isReadOnly}
                          className="absolute -top-1.5 -right-1.5 bg-gray-900 text-white rounded-full w-5 h-5 flex items-center justify-center shadow"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* No-vendor-cost toggle — a deliberate way to close out a job
                  that had no vendor charge (e.g. a utility restored power),
                  instead of leaving vendor/cost blank by accident. */}
              {!isReadOnly && (
                <label className="flex items-center gap-2 cursor-pointer w-fit">
                  <input
                    type="checkbox"
                    checked={noVendorCost}
                    className="w-3.5 h-3.5 accent-[#1B2E6B]"
                    onChange={e => {
                      setNoVendorCost(e.target.checked)
                      if (e.target.checked) setVendorRows([{ vendor: '', cost: '', pending: false }])
                    }}
                  />
                  <span className="text-sm font-bold text-gray-900">No Vendor Cost</span>
                </label>
              )}

              {/* Vendor rows */}
              {!noVendorCost && (<>
              {vendorRows.map((row, i) => (
                <div key={i} className="space-y-2">
                  <div className="grid grid-cols-[2fr_1fr] gap-3">
                    <div className="min-w-0">
                      <label className="form-label text-xs">
                        {i === 0 ? 'Vendor (leave blank if not applicable)' : `Vendor ${i + 1}`}
                      </label>
                      <FilterSelect
                        label={i === 0 ? 'Vendor' : `Vendor ${i + 1}`}
                        labelHidden
                        value={row.vendor}
                        options={row.vendor && !vendors.includes(row.vendor) ? [row.vendor, ...vendors] : vendors}
                        pinnedOptions={topVendors}
                        placeholder="Select Vendor"
                        placeholderValue=""
                        allowClear
                        disabled={isReadOnly}
                        onChange={v => {
                          const rows = [...vendorRows]
                          rows[i] = { ...rows[i], vendor: v }
                          setVendorRows(rows)
                        }}
                      />
                    </div>
                    <div>
                      <label className="form-label text-xs">{i === 0 ? 'Repair Cost*' : 'Repair Cost'}</label>
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          className="form-input pl-7 text-sm"
                          placeholder={row.pending ? 'Pending…' : 'Enter Value'}
                          value={row.cost}
                          disabled={isReadOnly || row.pending}
                          onChange={e => {
                            const val = e.target.value
                            if (val === '' || /^\d*\.?\d*$/.test(val)) {
                              const rows = [...vendorRows]
                              rows[i] = { ...rows[i], cost: val }
                              setVendorRows(rows)
                            }
                          }}
                        />
                      </div>
                    </div>
                  </div>
                  {!isReadOnly && row.vendor && (
                    <label className="flex items-center gap-2 cursor-pointer w-fit">
                      <input
                        type="checkbox"
                        checked={row.pending}
                        className="w-3.5 h-3.5 accent-[#1B2E6B]"
                        onChange={e => {
                          const rows = [...vendorRows]
                          rows[i] = { ...rows[i], pending: e.target.checked, cost: e.target.checked ? '' : rows[i].cost }
                          setVendorRows(rows)
                        }}
                      />
                      <span className="text-xs text-amber-600">Cost pending</span>
                    </label>
                  )}
                </div>
              ))}

              {/* Add / Delete Vendor */}
              {!isReadOnly && vendorRows.length < 7 && (
                <button
                  className="btn-green"
                  onClick={() => setVendorRows([...vendorRows, { vendor: '', cost: '', pending: repForm.final_status === 'Repaired - Awaiting Final Cost' }])}
                >
                  Add Vendor
                </button>
              )}
              {!isReadOnly && vendorRows.length > 1 && (
                <button
                  className="btn-red"
                  onClick={() => setVendorRows(vendorRows.slice(0, -1))}
                >
                  Delete Vendor
                </button>
              )}
              </>)}

              <div>
                <label className="form-label">Date Completed</label>
                <input
                  type="datetime-local"
                  className="form-input"
                  value={utcToLocalInput(repForm.date_completed as string | null | undefined)}
                  min={utcToLocalInput(repForm.start_date as string | null | undefined) || undefined}
                  onChange={e => setRep('date_completed', localInputToUtc(e.target.value) ?? '')}
                  disabled={isReadOnly}
                />
                {repForm.start_date && repForm.date_completed && new Date(repForm.date_completed as string) < new Date(repForm.start_date as string) && (
                  <p className="text-xs text-red-600 mt-1">Date Completed must be the same as or after the Start Date.</p>
                )}
              </div>

              {!isReadOnly && <p className="text-sm text-gray-500">Submit the changes above to notify the original sender.</p>}
              {!isReadOnly && (
                <button className="btn-submit" onClick={saveRepairs} disabled={
                  saving ||
                  !repForm.Work_Order_Type ||
                  (String(repForm.Work_Order_Type || '').startsWith('AFE') && !repForm.AFE_Number) ||
                  !repForm.final_status ||
                  !String(repForm.repair_details || '').trim() ||
                  (!noVendorCost && repForm.final_status !== 'Repaired - Awaiting Final Cost' && !vendorRows.some(r => r.vendor && r.cost)) ||
                  (!!repForm.start_date && !!repForm.date_completed && new Date(repForm.date_completed as string) < new Date(repForm.start_date as string))
                }>
                  {saving ? 'Submitting…' : 'Submit'}
                </button>
              )}
            </div>

            <CommentsSection
              comments={comments as never}
              ticketId={id}
              userName={userName || ''}
              userEmail={userEmail || ''}
              onRefresh={refreshData}
            />
          </div>
        )}
      </div>

    </div>
  )
}
