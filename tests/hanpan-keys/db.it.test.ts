// 로컬 Supabase 통합 시험: hanpan_keys 표·RLS·잠금 함수(설계 7장).
// HANPAN_IT=1 일 때만 돈다. 단위 시험 glob(tests/hanpan-keys/*.test.ts)에도 걸리므로
// 그 밖에는 모든 경우를 건너뛴다.
//   HANPAN_IT=1 node --test "tests/hanpan-keys/db.it.test.ts"
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { anonClient, deleteMember, newMember, psql, serviceClient } from './local-db.ts'
import type { Member } from './local-db.ts'
import { selectOwnHanpanKeys } from '../../hanpan-keys-query.js'

const IT = process.env.HANPAN_IT === '1'
const it = (name: string, fn: () => Promise<void>) =>
  test(name, { skip: IT ? false : 'HANPAN_IT=1 일 때만 돈다' }, fn)

const KID = 'hk-2026-11'
const TERMS = '2026-11-20'

type Row = {
  key_id: string
  member_id: string
  kid: string
  status: string
  issued_at: string
  terms_version: string
  device_type: string | null
  device_hash: string | null
  pc_consent_at: string | null
  activated_at: string | null
  revoked_at: string | null
  revoked_by: string | null
  last_seen_on: string | null
}
type Result = { outcome: string; row?: Row; kid?: string }

const created: string[] = []
const member = async (): Promise<Member> => {
  const m = await newMember()
  created.push(m.id)
  return m
}
after(async () => {
  for (const id of created) await deleteMember(id)
})

const rpc = async (fn: string, args: Record<string, unknown>): Promise<Result> => {
  const { data, error } = await serviceClient().rpc(fn, args)
  if (error) throw new Error(`${fn}: ${error.message}`)
  return data as Result
}
const issue = (m: string, terms = TERMS) =>
  rpc('hanpan_issue_key', { p_member: m, p_kid: KID, p_terms_version: terms })
const activate = (key: string, m: string, type: 'usb' | 'pc', hash: string, consent: string | null = null) =>
  rpc('hanpan_activate_key', {
    p_key: key,
    p_member: m,
    p_device_type: type,
    p_device_hash: hash,
    p_pc_consent_at: consent
  })
const status = (key: string) => rpc('hanpan_key_status', { p_key: key })
const revoke = (key: string, m: string, by = 'member') =>
  rpc('hanpan_revoke_key', { p_key: key, p_member: m, p_by: by })
const device = () => randomBytes(32).toString('hex')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

it('issues three keys and refuses the fourth until one is revoked', async () => {
  const m = await member()
  const keys: string[] = []
  for (let i = 0; i < 3; i++) {
    const r = await issue(m.id)
    assert.equal(r.outcome, 'ok')
    assert.equal(r.row?.status, 'issued')
    assert.equal(r.row?.kid, KID)
    assert.equal(r.row?.member_id, m.id)
    keys.push(r.row!.key_id)
  }
  assert.deepEqual(await issue(m.id), { outcome: 'limit' })
  assert.equal((await revoke(keys[0], m.id)).outcome, 'ok')
  assert.equal((await issue(m.id)).outcome, 'ok')
})

it('five concurrent issues give exactly three keys', async () => {
  const m = await member()
  const results = await Promise.all(Array.from({ length: 5 }, () => issue(m.id)))
  const outcomes = results.map((r) => r.outcome).sort()
  assert.deepEqual(outcomes, ['limit', 'limit', 'ok', 'ok', 'ok'])
  const { data } = await serviceClient().from('hanpan_keys').select('key_id').eq('member_id', m.id)
  assert.equal(data?.length, 3)
})

it('more than ten issues in 24 hours is too-many', async () => {
  const m = await member()
  for (let i = 0; i < 10; i++) {
    const r = await issue(m.id)
    assert.equal(r.outcome, 'ok', `발급 ${i + 1}번째`)
    assert.equal((await revoke(r.row!.key_id, m.id)).outcome, 'ok')
  }
  assert.deepEqual(await issue(m.id), { outcome: 'too-many' })
})

it('the same device activates again with a fresh activated_at', async () => {
  const m = await member()
  const key = (await issue(m.id)).row!.key_id
  const hash = device()
  const first = await activate(key, m.id, 'pc', hash, '2026-11-20T01:02:03.004Z')
  assert.equal(first.outcome, 'ok')
  assert.equal(first.row?.status, 'active')
  assert.equal(first.row?.device_type, 'pc')
  assert.equal(first.row?.device_hash, hash)
  await sleep(20)
  const second = await activate(key, m.id, 'pc', hash, '2026-11-21T05:06:07.008Z')
  assert.equal(second.outcome, 'ok')
  assert.ok(Date.parse(second.row!.activated_at!) > Date.parse(first.row!.activated_at!))
  assert.equal(Date.parse(second.row!.pc_consent_at!), Date.parse('2026-11-21T05:06:07.008Z'))
  // 밀리초로 잘렸는지
  assert.equal(psql(`select activated_at = date_trunc('milliseconds', activated_at) from hanpan_keys where key_id = '${key}'`), 't')
  assert.equal((await status(key)).outcome, 'active')
})

it('issuing records the terms version', async () => {
  const m = await member()
  const r = await issue(m.id, '2026-11-20')
  assert.equal(r.row?.terms_version, '2026-11-20')
  assert.equal(psql(`select issued_at = date_trunc('milliseconds', issued_at) from hanpan_keys where key_id = '${r.row!.key_id}'`), 't')
})

it('another device is used, a revoked key is revoked, another member is not-found', async () => {
  const m = await member()
  const other = await member()
  const key = (await issue(m.id)).row!.key_id
  assert.equal((await activate(key, m.id, 'usb', device())).outcome, 'ok')
  assert.deepEqual(await activate(key, m.id, 'usb', device()), { outcome: 'used' })
  // 같은 해시라도 기기 종류가 다르면 다른 기기다
  const k2 = (await issue(m.id)).row!.key_id
  const hash = device()
  assert.equal((await activate(k2, m.id, 'usb', hash)).outcome, 'ok')
  assert.deepEqual(await activate(k2, m.id, 'pc', hash, '2026-11-20T00:00:00.000Z'), { outcome: 'used' })
  // 다른 회원·없는 키
  assert.deepEqual(await activate(key, other.id, 'usb', device()), { outcome: 'not-found' })
  assert.deepEqual(await activate(randomUUID(), m.id, 'usb', device()), { outcome: 'not-found' })
  // 폐기된 키
  const k3 = (await issue(m.id)).row!.key_id
  await revoke(k3, m.id)
  assert.deepEqual(await activate(k3, m.id, 'usb', device()), { outcome: 'revoked' })
})

it('a fourth active key is refused at activation', async () => {
  const m = await member()
  for (let i = 0; i < 3; i++) {
    const key = (await issue(m.id)).row!.key_id
    assert.equal((await activate(key, m.id, 'usb', device())).outcome, 'ok')
  }
  // 발급 제한을 건너뛴 네 번째 행(예: 백업에서 되돌린 행)을 관리자 권한으로 직접 넣는다
  const { data, error } = await serviceClient()
    .from('hanpan_keys')
    .insert({ member_id: m.id, kid: KID, terms_version: TERMS })
    .select('key_id')
    .single()
  assert.equal(error, null)
  assert.deepEqual(await activate(data!.key_id, m.id, 'usb', device()), { outcome: 'limit' })
})

it('status writes last_seen_on once a day', async () => {
  const m = await member()
  const key = (await issue(m.id)).row!.key_id
  const xmin0 = psql(`select xmin from hanpan_keys where key_id = '${key}'`)
  assert.deepEqual(await status(key), { outcome: 'active', kid: KID })
  const today = psql(`select hanpan_key_kst_date(now())`)
  assert.equal(psql(`select last_seen_on from hanpan_keys where key_id = '${key}'`), today)
  const xmin1 = psql(`select xmin from hanpan_keys where key_id = '${key}'`)
  assert.notEqual(xmin1, xmin0)
  assert.deepEqual(await status(key), { outcome: 'active', kid: KID })
  assert.equal(psql(`select xmin from hanpan_keys where key_id = '${key}'`), xmin1)
  assert.deepEqual(await status(randomUUID()), { outcome: 'not-found' })
})

it('status on a revoked key does not write last_seen_on', async () => {
  const m = await member()
  const key = (await issue(m.id)).row!.key_id
  await revoke(key, m.id)
  const read = () =>
    psql(`select xmin || '|' || coalesce(last_seen_on::text, '') from hanpan_keys where key_id = '${key}'`)
  const before = read()
  assert.deepEqual(await status(key), { outcome: 'revoked', kid: KID })
  assert.deepEqual(await status(key), { outcome: 'revoked', kid: KID })
  const afterward = read()
  assert.equal(afterward, before)
  assert.ok(afterward.endsWith('|'), 'last_seen_on 은 비어 있어야 한다')
})

it('kst date flips at 15:00 UTC', async () => {
  assert.equal(psql(`select hanpan_key_kst_date('2026-11-20T14:59:59Z')`), '2026-11-20')
  assert.equal(psql(`select hanpan_key_kst_date('2026-11-20T15:00:00Z')`), '2026-11-21')
})

it('revoke clears the device hash, is idempotent and only for the owner', async () => {
  const m = await member()
  const other = await member()
  const key = (await issue(m.id)).row!.key_id
  await activate(key, m.id, 'usb', device())
  assert.deepEqual(await revoke(key, other.id), { outcome: 'not-found' })
  assert.deepEqual(await revoke(randomUUID(), m.id), { outcome: 'not-found' })
  const r1 = await revoke(key, m.id)
  assert.equal(r1.outcome, 'ok')
  assert.equal(r1.row?.status, 'revoked')
  assert.equal(r1.row?.device_hash, null)
  assert.equal(r1.row?.device_type, 'usb')
  assert.equal(r1.row?.revoked_by, 'member')
  assert.ok(r1.row?.revoked_at)
  await sleep(20)
  const r2 = await revoke(key, m.id, 'admin')
  assert.equal(r2.outcome, 'ok')
  assert.equal(r2.row?.revoked_at, r1.row?.revoked_at)
  assert.equal(r2.row?.revoked_by, 'member')
  assert.deepEqual(await status(key), { outcome: 'revoked', kid: KID })
})

it('members see only their own keys and cannot write or call the functions', async () => {
  const a = await member()
  const b = await member()
  const ka = (await issue(a.id)).row!.key_id
  const kb = (await issue(b.id)).row!.key_id

  const seen = await a.client.from('hanpan_keys').select('key_id')
  assert.equal(seen.error, null)
  assert.deepEqual(seen.data, [{ key_id: ka }])

  const ins = await a.client.from('hanpan_keys').insert({ member_id: a.id, kid: KID, terms_version: TERMS })
  assert.equal(ins.error?.code, '42501')
  const upd = await a.client.from('hanpan_keys').update({ status: 'active' }).eq('key_id', ka)
  assert.equal(upd.error?.code, '42501')
  const del = await a.client.from('hanpan_keys').delete().eq('key_id', ka)
  assert.equal(del.error?.code, '42501')

  for (const [fn, args] of [
    ['hanpan_issue_key', { p_member: a.id, p_kid: KID, p_terms_version: TERMS }],
    ['hanpan_activate_key', { p_key: ka, p_member: a.id, p_device_type: 'usb', p_device_hash: device(), p_pc_consent_at: null }],
    ['hanpan_key_status', { p_key: ka }],
    ['hanpan_revoke_key', { p_key: ka, p_member: a.id, p_by: 'member' }]
  ] as const) {
    const r = await a.client.rpc(fn, args)
    assert.equal(r.error?.code, '42501', `회원이 ${fn}`)
    const r2 = await anonClient().rpc(fn, args)
    assert.equal(r2.error?.code, '42501', `익명이 ${fn}`)
  }

  const anon = await anonClient().from('hanpan_keys').select('key_id')
  assert.equal(anon.error, null)
  assert.deepEqual(anon.data, [])

  // 관리자(profiles.role = 'admin')는 다른 회원의 키도 본다
  psql(`update profiles set role = 'admin' where id = '${b.id}'`)
  const adminSeen = await b.client.from('hanpan_keys').select('key_id').in('key_id', [ka, kb])
  assert.equal(adminSeen.data?.length, 2)
})

it('the member page lists only the signed-in admin own keys', async () => {
  // 회원 페이지 목록(data-store.js listHanpanKeys → selectOwnHanpanKeys)은 관리자에게도 본인 키만 보여야 한다
  const a = await member()
  const admin = await member()
  const ka = (await issue(a.id)).row!.key_id
  const own1 = (await issue(admin.id)).row!.key_id
  const own2 = (await issue(admin.id)).row!.key_id
  await revoke(own1, admin.id, 'member')
  psql(`update profiles set role = 'admin' where id = '${admin.id}'`)

  // 거르지 않으면 RLS 가 다른 회원의 키(ka)까지 보여 준다
  const raw = await admin.client.from('hanpan_keys').select('key_id').in('key_id', [ka, own1, own2])
  assert.equal(raw.data?.length, 3)

  const listed = await selectOwnHanpanKeys(admin.client, admin.id)
  // 폐기된 키는 뒤로 간다
  assert.deepEqual(listed.map((r: { key_id: string }) => r.key_id), [own2, own1])
  assert.ok(!listed.some((r: { key_id: string }) => r.key_id === ka))
  assert.deepEqual(await selectOwnHanpanKeys(admin.client, null), [])
})

it('deleting the member deletes the keys', async () => {
  const m = await member() // 도중에 실패해도 after()가 지운다
  const key = (await issue(m.id)).row!.key_id
  assert.equal((await status(key)).outcome, 'active')
  await deleteMember(m.id)
  assert.deepEqual(await status(key), { outcome: 'not-found' })
})
