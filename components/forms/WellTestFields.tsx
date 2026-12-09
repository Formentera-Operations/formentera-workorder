'use client'
import type { ReactNode } from 'react'
import FilterSelect from '@/components/ui/FilterSelect'
import { isRateInput, WELL_PRODUCTION_STATUSES, type WellTestValues } from '@/lib/well-test'

interface WellTestFieldsProps {
  values: WellTestValues
  onChange: (patch: Partial<WellTestValues>) => void
  // New-ticket form requires the three rates and the production status; the
  // edit form on an existing ticket does not, because tickets filed before
  // this section existed have none.
  required?: boolean
  disabled?: boolean
  // One line under the heading: lookup status, or what the user should do.
  hint?: ReactNode
}

const RATES: { key: 'oil' | 'gas' | 'water'; label: string }[] = [
  { key: 'oil', label: 'Oil (bbl/d)' },
  { key: 'gas', label: 'Gas (mcf/d)' },
  { key: 'water', label: 'Water (bbl/d)' },
]

function todayLocal(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export default function WellTestFields({ values, onChange, required = false, disabled = false, hint }: WellTestFieldsProps) {
  return (
    <div>
      <h3 className="text-lg font-bold text-gray-900 mb-1">Well Test</h3>
      {hint ? <p className="text-xs text-gray-500 mb-3">{hint}</p> : <div className="mb-3" />}

      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3">
          {RATES.map(({ key, label }) => (
            <div key={key}>
              <label className={`form-label${required ? ' form-label-required' : ''}`}>{label}</label>
              <input
                type="text"
                inputMode="decimal"
                className={`form-input px-3${disabled ? ' opacity-60 cursor-not-allowed' : ''}`}
                placeholder="0"
                value={values[key]}
                disabled={disabled}
                onChange={e => {
                  const v = e.target.value
                  if (isRateInput(v)) onChange({ [key]: v })
                }}
              />
            </div>
          ))}
        </div>

        <div>
          <label className="form-label">Well Test Date</label>
          <input
            type="date"
            className={`form-input${disabled ? ' opacity-60 cursor-not-allowed' : ''}`}
            value={values.date}
            max={todayLocal()}
            disabled={disabled}
            onChange={e => onChange({ date: e.target.value })}
          />
        </div>

        <FilterSelect
          label="Well Production Status"
          value={values.status}
          options={[...WELL_PRODUCTION_STATUSES]}
          placeholder="Select Well Production Status"
          placeholderValue=""
          required={required}
          disabled={disabled}
          allowClear
          onChange={v => onChange({ status: v })}
        />
      </div>
    </div>
  )
}
