// hanpan-keys 요청 처리. Web 표준(Request/Response/WebCrypto)만 쓴다.
// Deno(Edge Function)와 Node 24(node --test)에서 같은 코드로 돈다(설계 5장, 6장).
import { isKeyPayload, isUuid, parseActivateBody, toIsoMillis } from './contract.ts'
import type { ActivationPayload, KeyPayload, StatusPayload } from './contract.ts'
import type { Signer } from './signer.ts'

/** hanpan_keys 행(설계 7-1). supabase-js가 돌려주는 jsonb 모양 그대로 */
export type KeyRow = {
  key_id: string
  member_id: string
  kid: string
  status: 'issued' | 'active' | 'revoked'
  issued_at: string
  terms_version: string
  device_type: 'usb' | 'pc' | null
  device_hash: string | null
  pc_consent_at: string | null
  activated_at: string | null
}

/** 발급 문(설계 9-8). 환경값 HANPAN_OPEN_AT, HANPAN_EARLY_MEMBERS, HANPAN_TERMS_VERSION */
export interface GateConfig {
  openAt: Date
  earlyMembers: ReadonlySet<string>
  termsVersion: string
}

/** Postgres 함수 4개(설계 7-3)를 감싼 것 */
export interface KeyDb {
  issue(memberId: string, kid: string, termsVersion: string): Promise<{ outcome: 'ok' | 'limit' | 'too-many'; row?: KeyRow }>
  activate(a: {
    keyId: string
    memberId: string
    deviceType: 'usb' | 'pc'
    deviceHash: string
    pcConsentAt: string | null
  }): Promise<{ outcome: 'ok' | 'not-found' | 'revoked' | 'used' | 'limit'; row?: KeyRow }>
  status(keyId: string): Promise<{ outcome: 'active' | 'revoked' | 'not-found'; kid?: string }>
  revoke(keyId: string, memberId: string): Promise<{ outcome: 'ok' | 'not-found' }>
}

/** 로그인 토큰 확인. 없거나 무효면 null */
export type Auth = (bearer: string | null) => Promise<{ id: string } | null>

export interface Deps {
  db: KeyDb
  signer: Signer | { error: string }
  auth: Auth
  /** 읽지 못한 설정이면 { error } — 발급만 503으로 막는다 */
  gate: GateConfig | { error: string }
  now: () => Date
}

export const MAX_BODY_BYTES = 8 * 1024

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Netlify-CDN-Cache-Control': 'no-store',
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: HEADERS })

const fail = (status: number, error: string): Response => json(status, { error })

/** 환경값에서 발급 문 설정을 읽는다. 시각은 시간대(Z 또는 ±hh:mm)가 있어야 한다. */
export function readGate(env: {
  openAt: string | undefined
  earlyMembers: string | undefined
  termsVersion: string | undefined
}): GateConfig | { error: string } {
  const openAtText = (env.openAt ?? '').trim()
  if (!/(Z|[+-]\d{2}:\d{2})$/.test(openAtText)) return { error: 'open-at' }
  const openAt = new Date(openAtText)
  if (Number.isNaN(openAt.getTime())) return { error: 'open-at' }
  const termsVersion = (env.termsVersion ?? '').trim()
  if (termsVersion === '') return { error: 'terms-version' }
  const earlyMembers = new Set(
    (env.earlyMembers ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s !== '')
  )
  return { openAt, earlyMembers, termsVersion }
}

/** 경로 조각 중 정확히 'keys'인 첫 조각 뒤만 돌려준다. 끝의 '/'는 무시한다(설계 6-1). 'keys'가 없으면 null */
function routeParts(pathname: string): string[] | null {
  const segs = pathname.replace(/\/+$/, '').split('/')
  const at = segs.indexOf('keys')
  return at < 0 ? null : segs.slice(at + 1)
}

/** 로그용 경로 모양. 키 번호 같은 값은 남기지 않는다. */
export function routeShape(pathname: string): string {
  const rest = routeParts(pathname)
  if (!rest) return '(other)'
  if (rest.length === 0) return '/keys'
  if (rest.length === 1 && (rest[0] === 'activate' || rest[0] === 'status')) return `/keys/${rest[0]}`
  if (rest.length === 2 && rest[1] === 'revoke') return '/keys/:id/revoke'
  return '(other)'
}

const bearerOf = (req: Request): string | null => {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get('authorization') ?? '')
  return m ? m[1] : null
}

/** 본문을 8KB까지만 읽는다. 넘으면 'too-large' */
async function readBody(req: Request): Promise<string | 'too-large'> {
  const declared = Number(req.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return 'too-large'
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined)
      return 'too-large'
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return new TextDecoder().decode(all)
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const iso = (s: string): string => toIsoMillis(new Date(s))

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** POST /keys: 보안키 발급(설계 6-4) */
async function issue(req: Request, deps: Deps, signer: Signer): Promise<Response> {
  const gate = deps.gate
  if ('error' in gate) return fail(503, 'unavailable')
  const member = await deps.auth(bearerOf(req))
  if (!member) return fail(401, 'unauthorized')
  const text = await readBody(req)
  if (text === 'too-large') return fail(413, 'too-large')
  const body = parseJson(text)
  if (!isRecord(body) || body.termsVersion !== gate.termsVersion) return fail(400, 'terms')
  if (deps.now() < gate.openAt && !gate.earlyMembers.has(member.id.toLowerCase())) return fail(403, 'not-open')

  const r = await deps.db.issue(member.id, signer.issueKid, gate.termsVersion)
  if (r.outcome === 'limit') return fail(429, 'limit')
  if (r.outcome === 'too-many') return fail(429, 'too-many')
  if (r.outcome !== 'ok' || !r.row) throw new Error('issue: unexpected answer')
  const row = r.row
  const payload: KeyPayload = { v: 1, kid: row.kid, memberId: row.member_id, keyId: row.key_id, issuedAt: iso(row.issued_at) }
  return json(201, await signer.sign(row.kid, payload))
}

/** POST /keys/activate: 기기에 등록(설계 6-4 표 1~8) */
async function activate(req: Request, deps: Deps, signer: Signer): Promise<Response> {
  const text = await readBody(req)
  if (text === 'too-large') return fail(413, 'too-large')
  const body = parseActivateBody(parseJson(text))
  if (!body) return fail(400, 'bad-request')
  // 서명·kid 확인. 서명할 수 없는 kid(뺀 kid)의 키 파일도 등록하지 않는다(설계 8-6)
  const key = await signer.verify(body.key, isKeyPayload)
  if (!key || !signer.canSign(key.kid) || !isUuid(key.keyId) || !isUuid(key.memberId)) return fail(400, 'bad-key')

  const r = await deps.db.activate({
    keyId: key.keyId,
    memberId: key.memberId,
    deviceType: body.deviceType,
    deviceHash: body.deviceId,
    pcConsentAt: body.pcConsentAt ?? null,
  })
  switch (r.outcome) {
    case 'not-found':
      return fail(404, 'not-found')
    case 'revoked':
      return fail(403, 'revoked')
    case 'used':
      return fail(409, 'used')
    case 'limit':
      return fail(429, 'limit')
  }
  const row = r.row
  if (r.outcome !== 'ok' || !row || !row.device_type || !row.device_hash || !row.activated_at) {
    throw new Error('activate: unexpected answer')
  }
  // 앱은 keyId·memberId·deviceId를 보낸 값과 비교한다. 서명 kid는 키의 kid(설계 8-4)
  const payload: ActivationPayload = {
    v: 1,
    keyId: key.keyId,
    memberId: key.memberId,
    deviceType: row.device_type,
    deviceId: row.device_hash,
    activatedAt: iso(row.activated_at),
    ...(row.pc_consent_at ? { pcConsentAt: iso(row.pc_consent_at) } : {}),
  }
  return json(200, await signer.sign(key.kid, payload))
}

/** GET /keys/status?keyId=: 폐기 확인(설계 6-4) */
async function status(req: Request, deps: Deps, signer: Signer): Promise<Response> {
  const keyId = new URL(req.url).searchParams.get('keyId')
  if (!isUuid(keyId)) return fail(400, 'bad-request')
  const r = await deps.db.status(keyId)
  if (r.outcome === 'not-found') return fail(404, 'not-found')
  if (!r.kid || !signer.canSign(r.kid)) return fail(410, 'gone')
  const payload: StatusPayload = {
    v: 1,
    keyId,
    status: r.outcome === 'revoked' ? 'revoked' : 'active',
    serverTime: toIsoMillis(deps.now()),
  }
  return json(200, await signer.sign(r.kid, payload))
}

/** POST /keys/{keyId}/revoke: 본인 키 폐기(설계 6-4) */
async function revoke(req: Request, deps: Deps, keyId: string): Promise<Response> {
  const member = await deps.auth(bearerOf(req))
  if (!member) return fail(401, 'unauthorized')
  if (!isUuid(keyId)) return fail(404, 'not-found')
  const r = await deps.db.revoke(keyId, member.id)
  if (r.outcome !== 'ok') return fail(404, 'not-found')
  return json(200, { keyId, status: 'revoked' })
}

/** 로그용: Error 면 message 의 첫 줄, 아니면 종류 이름만 */
const firstLine = (e: unknown): string =>
  e instanceof Error ? (e.message.split(/\r?\n/, 1)[0] ?? '') : typeof e

export async function handle(req: Request, deps: Deps): Promise<Response> {
  // 서명 설정이 틀리면 모든 요청에 503(설계 8-3)
  const signer = deps.signer
  if ('error' in signer) return fail(503, 'unavailable')
  const rest = routeParts(new URL(req.url).pathname)
  const m = req.method
  try {
    if (rest && rest.length === 0 && m === 'POST') return await issue(req, deps, signer)
    if (rest && rest.length === 1 && rest[0] === 'activate' && m === 'POST') return await activate(req, deps, signer)
    if (rest && rest.length === 1 && rest[0] === 'status' && m === 'GET') return await status(req, deps, signer)
    if (rest && rest.length === 2 && rest[1] === 'revoke' && m === 'POST') return await revoke(req, deps, rest[0])
    return fail(404, 'not-found')
  } catch (e) {
    // DB·Auth 오류. 오류 글의 첫 줄만 남긴다(db.ts 가 이미 "<fn> failed" 로 줄여 둔다).
    // 요청 본문이나 키 값은 남기지 않는다
    console.error(`hanpan-keys internal: ${firstLine(e)}`)
    return fail(500, 'internal')
  }
}
