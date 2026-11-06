// 보안키 파일과 서버 응답의 모양. 앱 format.ts와 같은 규칙을 쓴다.

/** `hanpan.key`: 회원에게 발급한 키 */
export interface KeyPayload {
  v: 1
  kid: string
  memberId: string
  keyId: string
  issuedAt: string
}

/** `activation.json`: 서버가 키를 기기 하나에 묶은 결과 */
export interface ActivationPayload {
  v: 1
  keyId: string
  memberId: string
  deviceType: 'usb' | 'pc'
  /** 기기 번호의 SHA-256 hex */
  deviceId: string
  activatedAt: string
  pcConsentAt?: string
}

/** `GET /keys/status`의 응답 */
export interface StatusPayload {
  v: 1
  keyId: string
  status: 'active' | 'revoked'
  serverTime: string
}

export interface Signed<T> {
  payload: T
  kid: string
  /** canonicalJson(payload) UTF-8 바이트의 Ed25519 서명(base64) */
  sig: string
}

/** kid → 32바이트 Ed25519 공개키의 base64 */
export type PublicKeys = Readonly<Record<string, string>>

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isText = (v: unknown): v is string => typeof v === 'string' && v !== ''

export function isKeyPayload(p: unknown): p is KeyPayload {
  return (
    isRecord(p) &&
    p.v === 1 &&
    isText(p.kid) &&
    isText(p.memberId) &&
    isText(p.keyId) &&
    isText(p.issuedAt)
  )
}

export function isActivationPayload(p: unknown): p is ActivationPayload {
  return (
    isRecord(p) &&
    p.v === 1 &&
    isText(p.keyId) &&
    isText(p.memberId) &&
    (p.deviceType === 'usb' || p.deviceType === 'pc') &&
    isText(p.deviceId) &&
    isText(p.activatedAt) &&
    (p.pcConsentAt === undefined || isText(p.pcConsentAt))
  )
}

export function isStatusPayload(p: unknown): p is StatusPayload {
  return (
    isRecord(p) &&
    p.v === 1 &&
    isText(p.keyId) &&
    (p.status === 'active' || p.status === 'revoked') &&
    isText(p.serverTime)
  )
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEVICE_ID_RE = /^[0-9a-f]{64}$/

export const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID_RE.test(s)

/** 소문자 hex 64자(SHA-256) */
export const isDeviceId = (s: unknown): s is string => typeof s === 'string' && DEVICE_ID_RE.test(s)

/** UTC 밀리초 ISO 문자열 */
export const toIsoMillis = (d: Date): string => d.toISOString()

export type ActivateBody = {
  key: Signed<KeyPayload>
  deviceType: 'usb' | 'pc'
  deviceId: string
  pcConsentAt?: string
}

/** 활성화 요청 본문 검사. usb면 pcConsentAt을 버리고, pc면 필수이며 UTC 밀리초로 바꾼다. */
export function parseActivateBody(raw: unknown): ActivateBody | null {
  if (!isRecord(raw)) return null
  const key = raw.key
  if (!isRecord(key) || !isText(key.kid) || !isText(key.sig) || !isKeyPayload(key.payload)) return null
  if (raw.deviceType !== 'usb' && raw.deviceType !== 'pc') return null
  if (!isDeviceId(raw.deviceId)) return null
  const signed = key as unknown as Signed<KeyPayload>
  if (raw.deviceType === 'usb') {
    return { key: signed, deviceType: 'usb', deviceId: raw.deviceId }
  }
  if (!isText(raw.pcConsentAt)) return null
  const t = new Date(raw.pcConsentAt)
  if (Number.isNaN(t.getTime())) return null
  return { key: signed, deviceType: 'pc', deviceId: raw.deviceId, pcConsentAt: toIsoMillis(t) }
}
