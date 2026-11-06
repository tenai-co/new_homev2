// Ed25519 서명기. WebCrypto만 쓴다(Deno와 Node 24에서 같은 코드로 돈다).
import { canonicalJson } from './canonical.ts'
import type { PublicKeys, Signed } from './contract.ts'

/** 공개된 시험용 kid와 공개키. 운영에서는 거부한다(설계 8-3). */
export const TEST_KIDS = ['test1', 'dev1', 'rfc8032-test1']
export const TEST_PUBLIC_KEYS = ['11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=']

export interface SignerConfig {
  /** HANPAN_SIGNING_KEYS: {kid: pkcs8 base64} JSON 글 그대로 */
  signingKeys: string
  /** HANPAN_PUBLIC_KEYS: {kid: 공개키 base64} JSON 글 그대로 */
  publicKeys: string
  issueKid: string
  allowTestKeys: boolean
}

export interface Signer {
  issueKid: string
  publicKeys: PublicKeys
  canSign(kid: string): boolean
  sign<T>(kid: string, payload: T): Promise<Signed<T>>
  verify<T>(doc: unknown, isPayload: (p: unknown) => p is T): Promise<T | null>
}

const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

// WebCrypto 의 BufferSource 는 ArrayBuffer 기반 뷰만 받는다(SharedArrayBuffer 제외). new Uint8Array(n) 은 늘 ArrayBuffer 기반이다
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const toB64 = (b: Uint8Array): string => {
  let s = ''
  for (const x of b) s += String.fromCharCode(x)
  return btoa(s)
}

const b64urlToB64 = (s: string): string => {
  const b = s.replace(/-/g, '+').replace(/_/g, '/')
  return b + '='.repeat((4 - (b.length % 4)) % 4)
}

/** {kid: 글} 모양의 JSON을 읽는다. 아니면 null. */
function parseTextMap(raw: string): Record<string, string> | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (k === '' || typeof v !== 'string' || v === '') return null
    out[k] = v
  }
  return out
}

export async function createSigner(cfg: SignerConfig): Promise<Signer | { error: string }> {
  const signing = parseTextMap(cfg.signingKeys)
  const pubs = parseTextMap(cfg.publicKeys)
  if (!signing || !pubs) return { error: 'bad-config' }

  if (!cfg.allowTestKeys) {
    const usesTestKid = [...Object.keys(signing), ...Object.keys(pubs)].some((k) => TEST_KIDS.includes(k))
    const usesTestPub = Object.values(pubs).some((v) => TEST_PUBLIC_KEYS.includes(v))
    if (usesTestKid || usesTestPub) return { error: 'test-key' }
  }

  const privateKeys = new Map<string, CryptoKey>()
  for (const [kid, b64] of Object.entries(signing)) {
    try {
      const key = await crypto.subtle.importKey('pkcs8', fromB64(b64), { name: 'Ed25519' }, true, ['sign'])
      const jwk = await crypto.subtle.exportKey('jwk', key)
      if (typeof jwk.x !== 'string') return { error: 'bad-config' }
      // 비밀키에서 계산한 공개키가 공개 목록과 같아야 한다
      if (!has(pubs, kid) || b64urlToB64(jwk.x) !== pubs[kid]) return { error: 'pubkey-mismatch' }
      privateKeys.set(kid, key)
    } catch {
      return { error: 'bad-config' }
    }
  }

  if (!privateKeys.has(cfg.issueKid) || !has(pubs, cfg.issueKid)) return { error: 'issue-kid' }

  const publicKeys: PublicKeys = Object.freeze({ ...pubs })
  const verifyKeys = new Map<string, CryptoKey>()
  const verifyKeyOf = async (kid: string): Promise<CryptoKey | null> => {
    const cached = verifyKeys.get(kid)
    if (cached) return cached
    try {
      const raw = fromB64(publicKeys[kid]!)
      if (raw.length !== 32) return null
      const key = await crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify'])
      verifyKeys.set(kid, key)
      return key
    } catch {
      return null
    }
  }

  return {
    issueKid: cfg.issueKid,
    publicKeys,
    canSign: (kid) => privateKeys.has(kid),
    async sign<T>(kid: string, payload: T): Promise<Signed<T>> {
      const key = privateKeys.get(kid)
      if (!key) throw new Error(`no signing key for kid ${kid}`)
      const bytes = new TextEncoder().encode(canonicalJson(payload))
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, key, bytes))
      return { payload, kid, sig: toB64(sig) }
    },
    async verify<T>(doc: unknown, isPayload: (p: unknown) => p is T): Promise<T | null> {
      if (!isRecord(doc)) return null
      const { kid, sig, payload } = doc
      if (typeof kid !== 'string' || kid === '' || typeof sig !== 'string' || sig === '') return null
      if (!has(publicKeys, kid)) return null
      if (!isPayload(payload)) return null
      // 키 파일처럼 payload에 자기 kid가 있으면 문서 kid와 같아야 한다
      if (isRecord(payload) && 'kid' in payload && payload.kid !== kid) return null
      try {
        const signature = fromB64(sig)
        if (signature.length !== 64) return null
        const key = await verifyKeyOf(kid)
        if (!key) return null
        const bytes = new TextEncoder().encode(canonicalJson(payload))
        return (await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, bytes)) ? payload : null
      } catch {
        return null
      }
    },
  }
}
