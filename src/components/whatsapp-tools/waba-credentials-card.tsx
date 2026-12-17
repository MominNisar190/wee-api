'use client'

import { Eye, EyeOff, CheckCircle2, XCircle, Loader2 } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { WABACredentials, AccountSelection, CredentialType } from '@/types/whatsapp-tools'

interface ValidationState {
  status: 'idle' | 'validating' | 'valid' | 'invalid'
  message?: string
  wabaName?: string
}

interface WABACredentialsCardProps {
  side: 'source' | 'destination'
  credentials: WABACredentials
  onChange: (next: WABACredentials) => void
  validation?: ValidationState
  onValidate?: () => void
  disabled?: boolean
}

const ACCOUNT_SELECTION_OPTIONS: { value: AccountSelection; label: string; description: string }[] = [
  {
    value: 'manual',
    label: 'Enter Token Manually',
    description: 'Paste an access token for any WABA',
  },
  {
    value: 'connected',
    label: 'Connected WhatsApp Account',
    description: 'Use the account connected in Settings',
  },
]

const CREDENTIAL_TYPE_OPTIONS: { value: CredentialType; label: string; description: string }[] = [
  {
    value: 'self_token',
    label: 'Self Token',
    description: 'Your own permanent access token',
  },
  {
    value: 'tech_partner',
    label: 'Template Tech Partner Token',
    description: 'Token from a Tech Partner integration',
  },
]

export function WABACredentialsCard({
  side,
  credentials,
  onChange,
  validation,
  onValidate,
  disabled = false,
}: WABACredentialsCardProps) {
  const [showToken, setShowToken] = useState(false)

  const isSource = side === 'source'
  const title = isSource ? 'Source WhatsApp Business Account' : 'Destination WhatsApp Business Account'
  const gradientFrom = isSource ? 'from-blue-500/10' : 'from-emerald-500/10'
  const borderAccent = isSource ? 'border-blue-500/20' : 'border-emerald-500/20'
  const badgeColor = isSource ? 'bg-blue-500/10 text-blue-400 border-blue-500/20' : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'

  const update = (patch: Partial<WABACredentials>) => onChange({ ...credentials, ...patch })

  return (
    <div className={cn(
      'flex flex-col rounded-2xl border bg-gradient-to-b to-transparent p-6 gap-5',
      `bg-slate-900 ${gradientFrom} ${borderAccent}`,
    )}>
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className={cn('rounded-full border px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide', badgeColor)}>
            {isSource ? 'Source' : 'Destination'}
          </span>
          <h3 className="text-sm font-semibold text-white">{title}</h3>
        </div>
        {/* Validation badge */}
        {validation && validation.status !== 'idle' && (
          <div className="flex items-center gap-1.5 shrink-0">
            {validation.status === 'validating' && (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
            )}
            {validation.status === 'valid' && (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            )}
            {validation.status === 'invalid' && (
              <XCircle className="h-3.5 w-3.5 text-red-400" />
            )}
            <span className={cn('text-xs', {
              'text-slate-400': validation.status === 'validating',
              'text-emerald-400': validation.status === 'valid',
              'text-red-400': validation.status === 'invalid',
            })}>
              {validation.status === 'validating' ? 'Validating...' : (validation.wabaName ?? validation.message)}
            </span>
          </div>
        )}
      </div>

      {/* Account Selection */}
      <div className="space-y-2">
        <Label className="text-xs font-medium text-slate-400 uppercase tracking-wide">Account Selection</Label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {ACCOUNT_SELECTION_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={disabled}
              onClick={() => update({ accountSelection: opt.value })}
              className={cn(
                'flex flex-col items-start gap-0.5 rounded-xl border p-3 text-left transition-all',
                credentials.accountSelection === opt.value
                  ? 'border-primary/50 bg-primary/10 text-white'
                  : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-300',
                disabled && 'pointer-events-none opacity-50',
              )}
            >
              <span className="text-xs font-semibold">{opt.label}</span>
              <span className="text-[10px] opacity-70">{opt.description}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Credential Type */}
      <div className="space-y-2">
        <Label className="text-xs font-medium text-slate-400 uppercase tracking-wide">Credential Type</Label>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {CREDENTIAL_TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              disabled={disabled}
              onClick={() => update({ credentialType: opt.value })}
              className={cn(
                'flex flex-col items-start gap-0.5 rounded-xl border p-3 text-left transition-all',
                credentials.credentialType === opt.value
                  ? 'border-primary/50 bg-primary/10 text-white'
                  : 'border-slate-700 bg-slate-800/50 text-slate-400 hover:border-slate-600 hover:text-slate-300',
                disabled && 'pointer-events-none opacity-50',
              )}
            >
              <span className="text-xs font-semibold">{opt.label}</span>
              <span className="text-[10px] opacity-70">{opt.description}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Access Token */}
      <div className="space-y-1.5">
        <Label htmlFor={`${side}-token`} className="text-xs font-medium text-slate-300">
          Access Token <span className="text-red-400">*</span>
        </Label>
        <div className="relative">
          <Input
            id={`${side}-token`}
            type={showToken ? 'text' : 'password'}
            value={credentials.accessToken}
            onChange={(e) => update({ accessToken: e.target.value })}
            placeholder="EAAxxxxxxxxxxxxxxxxxxxxxxx..."
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 pr-10 font-mono text-xs focus:border-primary/50"
          />
          <button
            type="button"
            onClick={() => setShowToken((v) => !v)}
            aria-label={showToken ? 'Hide token' : 'Show token'}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 transition-colors"
          >
            {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        </div>
        <p className="text-[11px] text-slate-500">
          Sent securely to our server. Never stored permanently.
        </p>
      </div>

      {/* WABA ID */}
      <div className="space-y-1.5">
        <Label htmlFor={`${side}-waba`} className="text-xs font-medium text-slate-300">
          WABA ID <span className="text-red-400">*</span>
        </Label>
        <Input
          id={`${side}-waba`}
          type="text"
          value={credentials.wabaId}
          onChange={(e) => update({ wabaId: e.target.value })}
          placeholder="1234567890123456"
          disabled={disabled}
          autoComplete="off"
          className="bg-slate-800 border-slate-700 text-white placeholder:text-slate-500 font-mono text-xs focus:border-primary/50"
        />
        <p className="text-[11px] text-slate-500">
          WhatsApp Business Account ID from Meta Business Manager.
        </p>
      </div>

      {/* Validate button */}
      {onValidate && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onValidate}
          disabled={disabled || !credentials.accessToken.trim() || !credentials.wabaId.trim() || validation?.status === 'validating'}
          className="border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white w-full"
        >
          {validation?.status === 'validating' ? (
            <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Validating…</>
          ) : (
            `Validate ${isSource ? 'Source' : 'Destination'} Account`
          )}
        </Button>
      )}

      {/* Validation error */}
      {validation?.status === 'invalid' && validation.message && (
        <p className="rounded-lg bg-red-500/10 border border-red-500/20 px-3 py-2 text-xs text-red-400">
          {validation.message}
        </p>
      )}
    </div>
  )
}
