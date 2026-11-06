// 로컬 Supabase 통합 시험: 광고성 정보 수신 동의 표·함수·가입 트리거(설계 10-2).
// HANPAN_IT=1 일 때만 돈다. 단위 시험 glob(tests/hanpan-keys/*.test.ts)에도 걸리므로
// 그 밖에는 모든 경우를 건너뛴다.
//   HANPAN_IT=1 node --test "tests/hanpan-keys/consent.it.test.ts"
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { anonClient, deleteMember, localEnv, newMember, psql, serviceClient } from './local-db.ts'
import type { Member } from './local-db.ts'
import { signupConsentStored } from '../../marketing-consent.js'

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

/* ---------- 고침 1차(리뷰) ---------- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const meta = (promo: boolean, email: boolean, ver = TEXT) => ({
  marketing_promo_use: promo,
  marketing_email_ads: email,
  marketing_text_version: ver
})
const PW = 'pw-consent-it-1'
// 로컬 Auth 가 메일 확인을 건너뛰는지(config.toml [auth.email] enable_confirmations = false 이면 참)
const autoconfirm = async (): Promise<boolean> => {
  const { url, anonKey } = localEnv()
  const res = await fetch(url + '/auth/v1/settings', { headers: { apikey: anonKey } })
  const s = (await res.json()) as { mailer_autoconfirm?: boolean }
  return s.mailer_autoconfirm !== false
}
// 메일 확인 전 회원을 만든다. 메일 확인이 켜져 있으면 실제 가입으로, 꺼져 있으면 관리자 API 로.
const unconfirmed = async (email: string): Promise<string> => {
  if (!(await autoconfirm())) {
    const r = await anonClient().auth.signUp({ email, password: PW })
    if (r.error || !r.data.user) throw r.error ?? new Error('가입 실패')
    created.push(r.data.user.id)
    return r.data.user.id
  }
  const r = await serviceClient().auth.admin.createUser({ email, password: PW, email_confirm: false })
  if (r.error || !r.data.user) throw r.error ?? new Error('사용자 만들기 실패')
  created.push(r.data.user.id)
  return r.data.user.id
}

it('re-signing up an unconfirmed address with boxes records nothing and the page does not claim it did', async () => {
  // 재현(2026-11-06, 메일 확인 켬): 확인 전 주소로 다시 가입하면 GoTrue 는 같은 사용자를 돌려주지만
  // 새 메타데이터를 저장하지 않는다. 새 행이 없으므로 가입 트리거도 돌지 않는다.
  const email = `consent-it-resignup-${randomUUID()}@example.test`
  const id = await unconfirmed(email)
  await sleep(2200) // 같은 주소 메일 발송 간격 제한
  const r2 = await anonClient().auth.signUp({ email, password: PW, options: { data: meta(true, true) } })
  assert.equal(await stateOf(id), null, '두 번째 가입이 동의를 기록했다')
  if (!r2.error && r2.data.user) {
    // 응답은 같은 사용자다 — identities 로는 새 가입과 구별할 수 없다
    assert.equal(r2.data.user.id, id)
    // 화면은 응답의 저장된 메타데이터로 기록 여부를 판단한다 → 기록 없음
    assert.equal(signupConsentStored(r2.data.user, true, true), false)
  }
})

it('re-signing up a confirmed address with boxes records nothing and the page does not claim it did', async () => {
  // 운영 GoTrue(메일 확인 켬)는 오류 대신 identities 가 빈 가짜 사용자를 돌려주고 user_metadata 에
  // 방금 보낸 값을 담는다(리뷰 지적, signup.go sanitizeUser). 로컬 GoTrue 는 2026-11-06 에
  // 메일 확인을 켜도 끄도 'User already registered' 오류를 냈다. 어느 쪽이든 기록이 없어야 하고,
  // 가짜 사용자가 오면 화면이 기록됐다고 보면 안 된다.
  const email = `consent-it-confirmed-${randomUUID()}@example.test`
  const c = await serviceClient().auth.admin.createUser({ email, password: PW, email_confirm: true })
  if (c.error || !c.data.user) throw c.error ?? new Error('사용자 만들기 실패')
  created.push(c.data.user.id)
  const r2 = await anonClient().auth.signUp({ email, password: PW, options: { data: meta(true, true) } })
  assert.equal(await stateOf(c.data.user.id), null, '다시 가입이 동의를 기록했다')
  if (!r2.error && r2.data.user) {
    assert.notEqual(r2.data.user.id === c.data.user.id && (r2.data.user.identities ?? []).length > 0, true)
    assert.equal(signupConsentStored(r2.data.user, true, true), false)
  } else {
    assert.match(String(r2.error?.message), /already/i)
  }
})

it('a first signup with boxes is seen as recorded from the response alone', async () => {
  const email = `consent-it-first-${randomUUID()}@example.test`
  const r = await anonClient().auth.signUp({ email, password: PW, options: { data: meta(true, false) } })
  assert.equal(r.error, null)
  assert.ok(r.data.user)
  created.push(r.data.user.id)
  assert.equal(signupConsentStored(r.data.user, true, false), true)
  assert.equal(signupConsentStored(r.data.user, true, true), false)
  const s = await stateOf(r.data.user.id)
  assert.ok(s)
  assert.deepEqual([s.promo_use, s.email_ads, s.source], [true, false, 'signup'])
})

it('a metadata change before email confirmation is recorded as signup; after confirmation it is ignored', async () => {
  const email = `consent-it-update-${randomUUID()}@example.test`
  const id = await unconfirmed(email)
  assert.equal(await stateOf(id), null)
  // GoTrue 판에 따라 다시 가입할 때 메타데이터를 고칠 수 있다 — 그 경우를 직접 흉내 낸다
  psql(`update auth.users set raw_user_meta_data = raw_user_meta_data || '${JSON.stringify(meta(false, true))}'::jsonb where id = '${id}'`)
  const s = await stateOf(id)
  assert.ok(s)
  assert.deepEqual([s.promo_use, s.email_ads, s.source, s.text_version], [false, true, 'signup', TEXT])
  assert.equal((await logOf(id)).length, 1)
  // 동의와 무관한 메타데이터 변경은 이력을 늘리지 않는다
  psql(`update auth.users set raw_user_meta_data = raw_user_meta_data || '{"company":"x"}'::jsonb where id = '${id}'`)
  assert.equal((await logOf(id)).length, 1)

  // 메일 확인을 마친 회원의 메타데이터 변경은 기록하지 않는다(그 뒤는 set_marketing_consent 로만)
  // (newMember 는 가입 즉시 세션이 필요해 메일 확인이 꺼진 평소 설정에서만 돈다)
  if (await autoconfirm()) {
    const done = await member()
    psql(`update auth.users set raw_user_meta_data = raw_user_meta_data || '${JSON.stringify(meta(true, true))}'::jsonb where id = '${done.id}'`)
    assert.equal(await stateOf(done.id), null)
  }
})

it('text_version must look like YYYY-MM-DD', async () => {
  const m = await member()
  for (const bad of ['v2', '2026-11-2', '2026-11-20; drop', '', '20261120']) {
    const r = await m.client.rpc('set_marketing_consent', { p_promo_use: true, p_email_ads: false, p_text_version: bad })
    assert.ok(r.error, `판 ${JSON.stringify(bad)} 을 받았다`)
  }
  assert.equal(await stateOf(m.id), null)
  await set(m, true, false, '2026-12-01')
  assert.equal((await stateOf(m.id))?.text_version, '2026-12-01')

  // 가입 트리거는 막지 않고 'unknown' 으로 적는다
  const g = await member(meta(true, true, 'not-a-date'))
  const s = await stateOf(g.id)
  assert.ok(s)
  assert.equal(s.text_version, 'unknown')
  assert.equal((await logOf(g.id))[0].text_version, 'unknown')
})

it('deleting the member removes the consent rows', async () => {
  const m = await member({ marketing_promo_use: true, marketing_email_ads: true, marketing_text_version: TEXT })
  assert.ok(await stateOf(m.id))
  await deleteMember(m.id)
  assert.equal(await stateOf(m.id), null)
  assert.equal((await logOf(m.id)).length, 0)
})
