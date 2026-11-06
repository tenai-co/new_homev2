// 로컬 Supabase 위의 hanpan-keys 함수를 HTTP로 부르는 통합 시험(설계 6장).
// HANPAN_IT=1 일 때만 돈다. 먼저 이 저장소의 로컬 스택(553xx)과 함수를 띄운다.
//   npx supabase functions serve hanpan-keys --env-file supabase/.env.local --no-verify-jwt
//   HANPAN_IT=1 node --test "tests/hanpan-keys/api.it.test.ts"
// 공개 시각(HANPAN_OPEN_AT=11/20) 전에도 발급하도록, 회원 번호가 고정된 시험 회원(EARLY_ID)을
// supabase/.env.local의 HANPAN_EARLY_MEMBERS에 넣어 두었다. 이 시험은 그 번호로 회원을 만든다.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { deleteMember, localEnv, newMember, serviceClient } from './local-db.ts'
import { createSigner } from '../../supabase/functions/_shared/signer.ts'
import type { Signer } from '../../supabase/functions/_shared/signer.ts'
import { isActivationPayload, isKeyPayload, isStatusPayload } from '../../supabase/functions/_shared/contract.ts'

const IT = process.env.HANPAN_IT === '1'
const it = (name: string, fn: () => Promise<void>) =>
  test(name, { skip: IT ? false : 'HANPAN_IT=1 일 때만 돈다' }, fn)

const EARLY_ID = '00000000-0000-4000-8000-0000000017ee'
const OPEN_AT = Date.parse('2026-11-20T00:00:00+09:00')
const TERMS = '2026-11-20'
const RFC = {
  kid: 'rfc8032-test1',
  pkcs8: 'MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g',
  pub: '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=',
}

const base = () => `${localEnv().url}/functions/v1/hanpan-keys/keys`
const created: string[] = []
after(async () => {
  if (!IT) return
  for (const id of created) await deleteMember(id)
})

/** 고정 번호의 시험 회원을 새로 만들고 로그인한다(남은 것이 있으면 지운다) */
const earlyMember = async () => {
  await deleteMember(EARLY_ID)
  const email = `hanpan-it-early-${randomUUID()}@example.test`
  const password = `pw-${randomUUID()}`
  const { error } = await serviceClient().auth.admin.createUser({ id: EARLY_ID, email, password, email_confirm: true })
  if (error) throw error
  created.push(EARLY_ID)
  const client = createClient(localEnv().url, localEnv().anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data, error: e2 } = await client.auth.signInWithPassword({ email, password })
  if (e2 || !data.session) throw e2 ?? new Error('세션 없음')
  return { id: EARLY_ID, accessToken: data.session.access_token, client }
}

const post = (path: string, body: unknown, token?: string) =>
  fetch(`${base()}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })

const signer = async (): Promise<Signer> =>
  (await createSigner({
    signingKeys: JSON.stringify({ [RFC.kid]: RFC.pkcs8 }),
    publicKeys: JSON.stringify({ [RFC.kid]: RFC.pub }),
    issueKid: RFC.kid,
    allowTestKeys: true,
  })) as Signer

it('a member issues, the app activates, status is active, revoke makes it revoked', async () => {
  const s = await signer()
  const m = await earlyMember()

  const issued = await post('', { termsVersion: TERMS }, m.accessToken)
  assert.equal(issued.status, 201)
  assert.equal(issued.headers.get('cache-control'), 'no-store')
  assert.equal(issued.headers.get('netlify-cdn-cache-control'), 'no-store')
  const keyDoc = await issued.json()
  const key = await s.verify(keyDoc, isKeyPayload)
  assert.ok(key)
  assert.equal(key.memberId, m.id)
  assert.equal(key.kid, RFC.kid)

  const deviceId = randomBytes(32).toString('hex')
  const act = await post('/activate', { key: keyDoc, deviceType: 'pc', deviceId, pcConsentAt: '2026-11-20T09:00:00+09:00' })
  assert.equal(act.status, 200)
  const a = await s.verify(await act.json(), isActivationPayload)
  assert.ok(a)
  assert.equal(a.keyId, key.keyId)
  assert.equal(a.deviceId, deviceId)
  assert.equal(a.pcConsentAt, '2026-11-20T00:00:00.000Z')

  // 같은 기기는 다시 200, 다른 기기는 409
  assert.equal((await post('/activate', { key: keyDoc, deviceType: 'pc', deviceId, pcConsentAt: '2026-11-20T00:00:00.000Z' })).status, 200)
  const other = await post('/activate', { key: keyDoc, deviceType: 'usb', deviceId: randomBytes(32).toString('hex') })
  assert.equal(other.status, 409)
  assert.deepEqual(await other.json(), { error: 'used' })

  const st = await fetch(`${base()}/status?keyId=${key.keyId}`)
  assert.equal(st.status, 200)
  const sp = await s.verify(await st.json(), isStatusPayload)
  assert.equal(sp?.status, 'active')
  assert.ok(Math.abs(Date.parse(sp!.serverTime) - Date.now()) < 60_000)

  // 남의 키는 폐기하지 못한다
  const stranger = await newMember()
  created.push(stranger.id)
  assert.equal((await post(`/${key.keyId}/revoke`, {}, stranger.accessToken)).status, 404)

  const rv = await post(`/${key.keyId}/revoke`, {}, m.accessToken)
  assert.equal(rv.status, 200)
  assert.deepEqual(await rv.json(), { keyId: key.keyId, status: 'revoked' })
  const st2 = await s.verify(await (await fetch(`${base()}/status?keyId=${key.keyId}`)).json(), isStatusPayload)
  assert.equal(st2?.status, 'revoked')
  assert.equal((await post('/activate', { key: keyDoc, deviceType: 'pc', deviceId, pcConsentAt: '2026-11-20T00:00:00.000Z' })).status, 403)
})

it('a member outside earlyMembers cannot issue before openAt', async () => {
  const m = await newMember()
  created.push(m.id)
  const r = await post('', { termsVersion: TERMS }, m.accessToken)
  if (Date.now() < OPEN_AT) {
    assert.equal(r.status, 403)
    assert.deepEqual(await r.json(), { error: 'not-open' })
  } else {
    assert.equal(r.status, 201)
  }
})

it('a request without any header reaches the function', async () => {
  // apikey·Authorization 없이도 플랫폼이 막지 않고(401 아님) 함수가 404로 답한다
  const r = await fetch(`${base()}/status?keyId=${randomUUID()}`)
  assert.equal(r.status, 404)
  assert.deepEqual(await r.json(), { error: 'not-found' })
  const bad = await fetch(`${base()}/status?keyId=nope`)
  assert.equal(bad.status, 400)
})

it('a signed-out token cannot issue', async () => {
  const m = await earlyMember()
  const { error } = await m.client.auth.signOut({ scope: 'global' })
  assert.equal(error, null)
  const r = await post('', { termsVersion: TERMS }, m.accessToken)
  assert.equal(r.status, 401)
  assert.deepEqual(await r.json(), { error: 'unauthorized' })
})
