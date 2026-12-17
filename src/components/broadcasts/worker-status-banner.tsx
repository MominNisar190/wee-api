'use client'

import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

type Status = 'loading' | 'ok' | 'error' | 'not_configured'

export function WorkerStatusBanner() {
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState<string | null>(null)
  const [latency, setLatency] = useState<number | null>(null)

  useEffect(() => {
    async function check() {
      try {
        const res = await fetch('/api/health/redis')
        const data = await res.json()
        if (data.ok) {
          setStatus('ok')
          setLatency(data.latency_ms ?? null)
        } else if (data.state === 'not_configured') {
          setStatus('not_configured')
          setError(data.hint ?? data.error)
        } else {
          setStatus('error')
          setError(data.error ?? 'Redis unreachable')
        }
      } catch {
        setStatus('error')
        setError('Could not reach health endpoint')
      }
    }
    check()
  }, [])

  if (status === 'loading') return null
  if (status === 'ok') return null

  const isWarning = status === 'not_configured'

  return (
    <div className={`rounded-xl border px-4 py-3 flex items-start gap-3 text-sm ${
      isWarning
        ? 'border-amber-500/20 bg-amber-500/5'
        : 'border-red-500/20 bg-red-500/5'
    }`}>
      <AlertTriangle className={`h-4 w-4 mt-0.5 shrink-0 ${isWarning ? 'text-amber-400' : 'text-red-400'}`} />
      <div>
        <p className={`font-semibold ${isWarning ? 'text-amber-300' : 'text-red-300'}`}>
          {isWarning
            ? 'Redis not configured — broadcasts will queue but not send'
            : 'Redis unreachable — broadcasts will queue but not send'}
        </p>
        {error && (
          <p className="mt-0.5 text-xs text-slate-400">{error}</p>
        )}
        <p className="mt-1 text-xs text-slate-500">
          {isWarning
            ? 'Set REDIS_URL in your environment. Get the ioredis URL from console.upstash.com.'
            : 'Check your REDIS_URL and Upstash account. Run `npm run worker` separately to process broadcasts.'}
        </p>
      </div>
    </div>
  )
}
