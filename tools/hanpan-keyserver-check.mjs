#!/usr/bin/env node
// 한판 키 서버 서명 점검 도구. 서버 코드를 가져오지 않고, 앱과 같은 방식(node:crypto)으로 검증한다.
// 사용: node tools/hanpan-keyserver-check.mjs --base <url> --key-id <uuid> --pubkeys '<json>' [--activate <hanpan.key>]
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const MAX_SKEW_MS = 5 * 60_000
const MONITOR_DEVICE_ID = createHash('sha256').update('hanpan-device:monitor').digest('hex')

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v) => typeof v === 'string' && v !== ''

// 앱 format.ts 의 canonicalJson 과 같은 규칙(키 정렬, 공백 없음)
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`
  if (isRecord(value)) {
    const fields = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    return `{${fields.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** 서명 검증 결과: 통과하면 { payload }, 아니면 { reason } */
function verifySigned(doc, keys) {
  if (!isRecord(doc) || !isText(doc.kid) || !isText(doc.sig) || !isRecord(doc.payload)) {
    return { reason: '응답 모양이 서명 문서가 아님' }
  }
  if (!Object.prototype.hasOwnProperty.call(keys, doc.kid)) {
    return { reason: `kid 가 공개키 목록에 없음: ${doc.kid}` }
  }
  try {
    const raw = Buffer.from(keys[doc.kid], 'base64')
    if (raw.length !== 32) return { reason: `공개키 길이가 32바이트가 아님: ${doc.kid}` }
    const publicKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
    const signature = Buffer.from(doc.sig, 'base64')
    if (signature.length !== 64) return { reason: '서명 길이가 64바이트가 아님' }
    const ok = verify(null, Buffer.from(canonicalJson(doc.payload), 'utf8'), publicKey, signature)
    return ok ? { payload: doc.payload } : { reason: '서명이 맞지 않음' }
  } catch {
    return { reason: '서명 검증 중 오류' }
  }
}

function parsePubkeys(raw) {
  try {
    const p = JSON.parse(raw)
    if (isRecord(p) && Object.values(p).every(isText)) return p
  } catch {
    // 아래에서 처리
  }
  return null
}

async function readJson(res) {
  try {
    return await res.json()
  } catch {
    return undefined
  }
}

/**
 * 점검을 돌린다. 반환: { ok: true } 또는 { ok: false, reason }(한 줄).
 * opts.fetchImpl, opts.now 는 시험용.
 */
export async function check({ base, keyId, pubkeys, activate, fetchImpl = fetch, now = () => Date.now() }) {
  const keys = parsePubkeys(pubkeys ?? '')
  if (!keys) return { ok: false, reason: '--pubkeys 가 {kid: 공개키} JSON 이 아님' }
  const root = String(base).replace(/\/+$/, '')

  try {
    if (activate) {
      const keyDoc = JSON.parse(readFileSync(activate, 'utf8'))
      const res = await fetchImpl(`${root}/keys/activate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: keyDoc, deviceType: 'usb', deviceId: MONITOR_DEVICE_ID }),
      })
      if (res.status !== 200) return { ok: false, reason: `activate 응답 코드 ${res.status}` }
      if (!(res.headers.get('cache-control') ?? '').toLowerCase().includes('no-store')) {
        return { ok: false, reason: 'activate 응답 cache-control 에 no-store 가 없음' }
      }
      const v = verifySigned(await readJson(res), keys)
      if (!v.payload) return { ok: false, reason: `activate ${v.reason}` }
      const p = v.payload
      if (p.keyId !== keyId) return { ok: false, reason: 'activate keyId 가 기대와 다름' }
      if (p.deviceType !== 'usb' || p.deviceId !== MONITOR_DEVICE_ID) {
        return { ok: false, reason: 'activate 기기 정보가 요청과 다름' }
      }
    }

    const res = await fetchImpl(`${root}/keys/status?keyId=${encodeURIComponent(keyId)}`)
    if (res.status !== 200) return { ok: false, reason: `status 응답 코드 ${res.status}` }
    if (!(res.headers.get('cache-control') ?? '').toLowerCase().includes('no-store')) {
      return { ok: false, reason: 'status 응답 cache-control 에 no-store 가 없음' }
    }
    const v = verifySigned(await readJson(res), keys)
    if (!v.payload) return { ok: false, reason: `status ${v.reason}` }
    const p = v.payload
    if (p.v !== 1 || (p.status !== 'active' && p.status !== 'revoked')) {
      return { ok: false, reason: 'status payload 모양이 계약과 다름' }
    }
    if (p.keyId !== keyId) return { ok: false, reason: 'status keyId 가 요청과 다름' }
    // 카나리 키는 늘 active 여야 한다(설계 12-3). 폐기됐으면 서명이 맞아도 실패로 알린다
    if (p.status !== 'active') return { ok: false, reason: `카나리 키 상태가 active 가 아님: ${p.status}` }
    const t = Date.parse(p.serverTime)
    if (!Number.isFinite(t) || Math.abs(t - now()) > MAX_SKEW_MS) {
      return { ok: false, reason: `serverTime 이 현재와 5분 넘게 차이남: ${p.serverTime}` }
    }
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: `요청 실패: ${String(e?.message ?? e).split('\n')[0]}` }
  }
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const base = arg('base')
  const keyId = arg('key-id')
  const pubkeys = arg('pubkeys')
  if (!base || !keyId || !pubkeys) {
    console.error("사용법: node tools/hanpan-keyserver-check.mjs --base <url> --key-id <uuid> --pubkeys '<json>' [--activate <hanpan.key>]")
    process.exit(1)
  }
  const r = await check({ base, keyId, pubkeys, activate: arg('activate') })
  if (r.ok) {
    console.log('OK: 키 서버 서명 점검 통과')
  } else {
    console.error(`FAIL: ${r.reason}`)
    process.exit(1)
  }
}
