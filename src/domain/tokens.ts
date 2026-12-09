/**
 * OAuth token pairs. Tokens are JWTs (ANAF issues JWTs when asked with
 * `token_content_type=jwt`) signed with the installation secret; the database
 * row is what makes one valid, so revocation and rotation are immediate.
 */
import { createHmac, randomUUID } from 'node:crypto'

import type { Store, Token, User } from '../store/store.ts'

const base64url = (value: string | Buffer): string => Buffer.from(value).toString('base64url')

const signJwt = (claims: Record<string, unknown>, secret: string): string => {
  const header = base64url(JSON.stringify({ alg: 'HS512', typ: 'JWT', kid: 'anaf-sim' }))
  const payload = base64url(JSON.stringify(claims))
  const signature = createHmac('sha512', secret).update(`${header}.${payload}`).digest('base64url')
  return `${header}.${payload}.${signature}`
}

export interface IssuedPair {
  accessToken: string
  refreshToken: string
  expiresIn: number
  pairId: string
}

export const issueTokenPair = (
  store: Store,
  input: {
    user: User
    clientId: string
    now: number
    issuer: string
    /**
     * When the refresh token dies. Fixed at the certificate login (the ERP's
     * integration guide: the 365-day window does not restart on a refresh), so
     * a rotation passes the old refresh token's expiry along.
     */
    refreshExpiresAt?: number
  },
): IssuedPair => {
  const settings = store.settings.get()
  const secret = store.settings.secret()
  const pairId = randomUUID()
  const issuedAtSeconds = Math.floor(input.now / 1000)
  const common = {
    iss: input.issuer,
    sub: input.user.id,
    token_type: 'Bearer',
    scope: 'clientappid info issuer role serial',
    role: 'HELLO,EFACTURA,ETRANSPORT,SRV_EFACTURA',
    serial: input.user.serial,
    clientappid: input.clientId,
    iat: issuedAtSeconds,
    nbf: issuedAtSeconds,
  }
  const accessToken = signJwt(
    { ...common, exp: issuedAtSeconds + settings.accessTokenLifetimeSeconds, jti: randomUUID() },
    secret,
  )
  const refreshExpiresAt = input.refreshExpiresAt ?? input.now + settings.refreshTokenLifetimeSeconds * 1000
  const refreshToken = signJwt(
    { ...common, exp: Math.floor(refreshExpiresAt / 1000), jti: randomUUID(), refresh: true },
    secret,
  )
  store.database.transaction(() => {
    const shared = { pairId, userId: input.user.id, clientId: input.clientId, issuedAt: input.now }
    store.tokens.insert({
      ...shared,
      token: accessToken,
      kind: 'access',
      expiresAt: input.now + settings.accessTokenLifetimeSeconds * 1000,
    })
    store.tokens.insert({
      ...shared,
      token: refreshToken,
      kind: 'refresh',
      expiresAt: refreshExpiresAt,
    })
  })
  return { accessToken, refreshToken, expiresIn: settings.accessTokenLifetimeSeconds, pairId }
}

export type TokenProblem = 'missing' | 'unknown' | 'revoked' | 'expired' | 'wrong-kind' | 'user-deleted'

/** Resolves a token to its row and user, or says why it is not usable. */
export const resolveToken = (
  store: Store,
  token: string | null,
  kind: Token['kind'],
  now: number,
): { token: Token; user: User } | { problem: TokenProblem } => {
  if (!token) return { problem: 'missing' }
  const row = store.tokens.get(token)
  if (!row) return { problem: 'unknown' }
  if (row.kind !== kind) return { problem: 'wrong-kind' }
  if (row.revokedAt !== null) return { problem: 'revoked' }
  if (row.expiresAt <= now) return { problem: 'expired' }
  const user = store.users.get(row.userId)
  if (!user) return { problem: 'user-deleted' }
  return { token: row, user }
}
