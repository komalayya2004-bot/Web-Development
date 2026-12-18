const API_BASE_URL = (
  import.meta.env.VITE_API_URL ?? ''
).replace(/\/+$/, '')

export class ApiError extends Error {
  readonly status: number
  readonly data: unknown

  constructor(message: string, status: number, data: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
  }
}

interface ApiRequestOptions extends RequestInit {
  token?: string
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { token, ...requestOptions } = options

  if (!path.startsWith('/api/') || path.startsWith('//')) {
    throw new Error('Invalid API path')
  }

  const headers = new Headers(requestOptions.headers)

  headers.set('Accept', 'application/json')

  if (
    typeof requestOptions.body === 'string' &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json')
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`)
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...requestOptions,
    headers,
  })

  const data: unknown = await response.json().catch(() => null)

  if (!response.ok) {
    let message = `API request failed: HTTP ${response.status}`

    if (typeof data === 'object' && data !== null) {
      if ('error' in data && typeof data.error === 'string') {
        message = data.error
      } else if (
        'message' in data &&
        typeof data.message === 'string'
      ) {
        message = data.message
      }
    }

    throw new ApiError(message, response.status, data)
  }

  if (data === null) {
    throw new ApiError(
      'Invalid API response',
      response.status,
      data,
    )
  }

  return data as T
}
