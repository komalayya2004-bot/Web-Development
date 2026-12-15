import { useEffect, useState } from 'react'

type HealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; httpStatus: number; body: unknown }
  | { kind: 'error'; message: string; httpStatus?: number; body?: unknown }

function ApiHealth() {
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()

    fetch(`${import.meta.env.VITE_API_URL ?? ''}/api/v1/health`, { signal: controller.signal })
      .then(async (res) => {
        const body: unknown = await res.json().catch(() => null)
        if (res.ok) {
          setHealth({ kind: 'ok', httpStatus: res.status, body })
        } else {
          setHealth({ kind: 'error', message: `HTTP ${res.status}`, httpStatus: res.status, body })
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setHealth({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
      })

    return () => controller.abort()
  }, [])

  return (
    <main className="page">
      <h1>StockRoom</h1>
      <section className="card">
        <h2>API health</h2>
        {health.kind === 'loading' && <p>Checking…</p>}
        {health.kind === 'ok' && <p className="status ok">API is healthy</p>}
        {health.kind === 'error' && <p className="status error">API check failed: {health.message}</p>}
        {health.kind !== 'loading' && 'body' in health && health.body !== undefined && (
          <pre>{JSON.stringify(health.body, null, 2)}</pre>
        )}
      </section>
    </main>
  )
}

export default ApiHealth
