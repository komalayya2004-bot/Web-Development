
import { useEffect, useState } from 'react'
import { apiRequest, ApiError } from '../services/apiClient'

type HealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; body: unknown }
  | { kind: 'error'; message: string; body?: unknown }

function ApiHealth() {
  const [health, setHealth] = useState<HealthState>({
    kind: 'loading',
  })

  useEffect(() => {
    const controller = new AbortController()

    apiRequest<unknown>('/api/v1/health', {
      signal: controller.signal,
    })
      .then((body) => {
        if (controller.signal.aborted) return
        setHealth({ kind: 'ok', body })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return

        if (err instanceof ApiError) {
          setHealth({
            kind: 'error',
            message: `HTTP ${err.status}: ${err.message}`,
            body: err.data,
          })
        } else {
          setHealth({
            kind: 'error',
            message:
              err instanceof Error ? err.message : String(err),
          })
        }
      })

    return () => controller.abort()
  }, [])

  return (
    <main className="page">
      <h1>StockRoom</h1>

      <section className="card">
        <h2>API health</h2>

        {health.kind === 'loading' && <p>Checking...</p>}

        {health.kind === 'ok' && (
          <p className="status ok">API is healthy</p>
        )}

        {health.kind === 'error' && (
          <p className="status error">
            API check failed: {health.message}
          </p>
        )}

        {health.kind !== 'loading' &&
          'body' in health &&
          health.body !== undefined && (
            <pre>{JSON.stringify(health.body, null, 2)}</pre>
          )}
      </section>
    </main>
  )
}

export default ApiHealth
