// 로컬 Supabase 통합 시험: 광고성 정보 수신 동의 표·함수·가입 트리거(설계 10-2).
// HANPAN_IT=1 일 때만 돈다. 단위 시험 glob(tests/hanpan-keys/*.test.ts)에도 걸리므로
// 그 밖에는 모든 경우를 건너뛴다.
//   HANPAN_IT=1 node --test "tests/hanpan-keys/consent.it.test.ts"
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { anonClient, deleteMember, newMember, serviceClient } from './local-db.ts'
import type { Member } from './local-db.ts'

const IT = process.env.HANPAN_IT === '1'
const it = (name: string, fn: () => Promise<void>) =>
  test(name, { skip: IT ? false : 'HANPAN_IT=1 일 때만 돈다' }, fn)

const TEXT = '2026-11-20'

type State = {
  member_id: string
  promo_use: boolean
  promo_use_at: string | null
  email_ads: boolean
  email_ads_at: string | null
  updated_at: string
  text_version: string
  source: string
}
type Log = {
  id: number
  member_id: string
  promo_use: boolean
  email_ads: boolean
  text_version: string
  source: string
  created_at: string
}

const created: string[] = []
const member = async (data?: Record<string, unknown>): Promise<Member> => {
  const m = await newMember(undefined, data)
  created.push(m.id)
  return m
}
after(async () => {
  for (const id of created) await deleteMember(id)
})

// 관리자 권한으로 본다(RLS 와 무관하게 실제로 무엇이 쓰였는지)
const stateOf = async (id: string): Promise<State | null> => {
  const { data, error } = await serviceClient().from('marketing_consents').select('*').eq('member_id', id).maybeSingle()
  if (error) throw error
  return data as State | null
}
const logOf = async (id: string): Promise<Log[]> => {
  const { data, error } = await serviceClient()
    .from('marketing_consent_log')
    .select('*')
    .eq('member_id', id)
    .order('id', { ascending: true })
  if (error) throw error
  return data as Log[]
}
const set = async (m: Member, promo: boolean, email: boolean, text = TEXT) => {
  const { data, error } = await m.client.rpc('set_marketing_consent', {
    p_promo_use: promo,
    p_email_ads: email,
    p_text_version: text
  })
  if (error) throw new Error(`set_marketing_consent: ${error.message}`)
  return data as { processedAt: string }
}

it('a signup with both boxes writes the state and one log line', async () => {
  const m = await member({ marketing_promo_use: true, marketing_email_ads: true, marketing_text_version: TEXT })
  const s = await stateOf(m.id)
  assert.ok(s)
  assert.equal(s.promo_use, true)
  assert.equal(s.email_ads, true)
  assert.ok(s.promo_use_at)
  assert.ok(s.email_ads_at)
  assert.equal(s.source, 'signup')
  assert.equal(s.text_version, TEXT)
  const log = await logOf(m.id)
  assert.equal(log.length, 1)
  assert.deepEqual(
    { p: log[0].promo_use, e: log[0].email_ads, src: log[0].source, v: log[0].text_version },
    { p: true, e: true, src: 'signup', v: TEXT }
  )
})

it('a signup with one box keeps the other off', async () => {
  const m = await member({ marketing_promo_use: false, marketing_email_ads: true, marketing_text_version: TEXT })
  const s = await stateOf(m.id)
  assert.ok(s)
  assert.equal(s.promo_use, false)
  assert.equal(s.promo_use_at, null)
  assert.equal(s.email_ads, true)
  assert.ok(s.email_ads_at)
})

it('a signup with no box writes nothing', async () => {
  const plain = await member()
  assert.equal(await stateOf(plain.id), null)
  assert.equal((await logOf(plain.id)).length, 0)
  // 둘 다 거짓을 억지로 넘겨도 의사 표시로 보지 않는다(카드로 다시 묻는다)
  const falsy = await member({ marketing_promo_use: false, marketing_email_ads: false, marketing_text_version: TEXT })
  assert.equal(await stateOf(falsy.id), null)
  // 엉뚱한 값은 가입을 막지 않고 무시한다
  const junk = await member({ marketing_promo_use: 'yes please', marketing_email_ads: 1 })
  assert.equal(await stateOf(junk.id), null)
})

it('a member changes only their own consent and every change is logged', async () => {
  const a = await member()
  const b = await member()
  const r1 = await set(a, true, true)
  assert.ok(Number.isFinite(Date.parse(r1.processedAt)))
  const first = await stateOf(a.id)
  assert.ok(first)
  assert.equal(first.source, 'member-page')

  await set(a, true, false) // 이메일 수신 철회
  const after2 = await stateOf(a.id)
  assert.ok(after2)
  assert.equal(after2.promo_use, true)
  assert.equal(after2.email_ads, false)
  // 켠 시각은 마지막으로 켠 때를 그대로 남긴다
  assert.equal(after2.promo_use_at, first.promo_use_at)
  assert.equal(after2.email_ads_at, first.email_ads_at)

  await new Promise((r) => setTimeout(r, 20))
  await set(a, true, true) // 다시 켜면 새 시각
  const after3 = await stateOf(a.id)
  assert.ok(after3 && after3.email_ads_at && first.email_ads_at)
  assert.ok(Date.parse(after3.email_ads_at) > Date.parse(first.email_ads_at))
  assert.equal(after3.promo_use_at, first.promo_use_at)

  const log = await logOf(a.id)
  assert.deepEqual(
    log.map((l) => [l.promo_use, l.email_ads, l.source]),
    [
      [true, true, 'member-page'],
      [true, false, 'member-page'],
      [true, true, 'member-page']
    ]
  )
  // b 는 그대로
  assert.equal(await stateOf(b.id), null)

  // 본인 행은 읽히고, 남의 행은 안 보인다(RLS)
  const own = await a.client.from('marketing_consents').select('member_id')
  assert.equal(own.error, null)
  assert.deepEqual(own.data, [{ member_id: a.id }])
  const other = await b.client.from('marketing_consents').select('member_id')
  assert.deepEqual(other.data, [])
  const otherLog = await b.client.from('marketing_consent_log').select('id')
  assert.deepEqual(otherLog.data, [])
  const ownLog = await a.client.from('marketing_consent_log').select('id')
  assert.equal(ownLog.data?.length, 3)
})

it('one consent can be on while the other is off', async () => {
  const m = await member()
  await set(m, true, false)
  const s = await stateOf(m.id)
  assert.ok(s)
  assert.equal(s.promo_use, true)
  assert.ok(s.promo_use_at)
  assert.equal(s.email_ads, false)
  assert.equal(s.email_ads_at, null)
})

it('saving both off records a refusal row', async () => {
  const m = await member()
  await set(m, false, false)
  const s = await stateOf(m.id)
  assert.ok(s)
  assert.equal(s.promo_use, false)
  assert.equal(s.email_ads, false)
  assert.equal(s.promo_use_at, null)
  assert.equal(s.email_ads_at, null)
  assert.equal((await logOf(m.id)).length, 1)
})

it('bad input is refused', async () => {
  const m = await member()
  const { error } = await m.client.rpc('set_marketing_consent', {
    p_promo_use: null,
    p_email_ads: true,
    p_text_version: TEXT
  })
  assert.ok(error)
  const long = await m.client.rpc('set_marketing_consent', {
    p_promo_use: true,
    p_email_ads: true,
    p_text_version: 'x'.repeat(65)
  })
  assert.ok(long.error)
  assert.equal(await stateOf(m.id), null)
})

it('anon cannot call set_marketing_consent and members cannot write the tables', async () => {
  const anon = anonClient()
  const r = await anon.rpc('set_marketing_consent', { p_promo_use: true, p_email_ads: true, p_text_version: TEXT })
  assert.ok(r.error, 'anon 이 함수를 불렀다')

  const m = await member()
  const ins = await m.client
    .from('marketing_consents')
    .insert({ member_id: m.id, promo_use: true, email_ads: true, text_version: TEXT, source: 'member-page' })
  assert.ok(ins.error, '회원이 상태 표에 직접 썼다')
  const logIns = await m.client
    .from('marketing_consent_log')
    .insert({ member_id: m.id, promo_use: true, email_ads: true, text_version: TEXT, source: 'member-page' })
  assert.ok(logIns.error, '회원이 이력 표에 직접 썼다')

  await set(m, true, true)
  const upd = await m.client.from('marketing_consents').update({ email_ads: false }).eq('member_id', m.id).select()
  // 권한이 없으면 오류이거나, 바뀐 행이 없어야 한다
  assert.ok(upd.error || (upd.data ?? []).length === 0)
  const del = await m.client.from('marketing_consent_log').delete().eq('member_id', m.id).select()
  assert.ok(del.error || (del.data ?? []).length === 0)
  const s = await stateOf(m.id)
  assert.equal(s?.email_ads, true)
  assert.equal((await logOf(m.id)).length, 1)

  // 이력은 관리자 권한으로도 고칠 수 없다
  const svcUpd = await serviceClient().from('marketing_consent_log').update({ email_ads: false }).eq('member_id', m.id)
  assert.ok(svcUpd.error, '이력을 고칠 수 있었다')
})

it('deleting the member removes the consent rows', async () => {
  const m = await member({ marketing_promo_use: true, marketing_email_ads: true, marketing_text_version: TEXT })
  assert.ok(await stateOf(m.id))
  await deleteMember(m.id)
  assert.equal(await stateOf(m.id), null)
  assert.equal((await logOf(m.id)).length, 0)
})
