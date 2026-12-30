import type { KitchenRequest } from '@dinehalo/contracts'
export async function kitchenRequest<T>(token: string, input: KitchenRequest): Promise<T> {
  let response: Response
  let body: T & { ok?: boolean; error?: { code?: string } }
  try {
    response = await fetch('/api/kitchen', {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Store-Version': '1',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10000),
    })
    body = await response.json()
  } catch {
    throw Error('UNKNOWN')
  }
  if (response.status >= 500) throw Error('UNKNOWN')
  if (!response.ok || !body.ok) throw Error(body.error?.code ?? 'INVALID')
  return body
}
