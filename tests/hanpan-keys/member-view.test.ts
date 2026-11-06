import test from 'node:test'
import assert from 'node:assert/strict'
// 회원 페이지 모듈의 순수 함수만 시험한다. 모듈은 document가 없으면 화면 연결을 건너뛴다.
import {
  HANPAN_OPEN_FROM,
  HANPAN_TERMS_VERSION,
  HANPAN_TERMS_URL,
  RELEASES_PAGE,
  isHanpanOpen,
  keyRowView,
  liveKeyCount,
  pickWindowsAsset,
  issueErrorText,
  MARKETING_TEXT_VERSION,
  CONSENT_CARD_SNOOZE_MS,
  consentResultText,
  consentAction,
  kstLongDate,
  lastChangedAt,
  isCardSnoozed,
} from '../../hanpan-member.js'

const row = (over: Record<string, unknown>) => ({
  key_id: '11111111-1111-4111-8111-111111111111',
  status: 'issued',
  issued_at: '2026-11-20T01:00:00.000+00:00',
  device_type: null,
  activated_at: null,
  revoked_at: null,
  last_seen_on: null,
  ...over,
})

test('constants match the server and the brief', () => {
  assert.equal(HANPAN_OPEN_FROM, '2026-11-20T00:00:00+09:00')
  assert.equal(HANPAN_TERMS_VERSION, '2026-11-20')
  assert.equal(HANPAN_TERMS_URL, '/hanpan-terms')
  assert.equal(RELEASES_PAGE, 'https://github.com/tenaico/hanpan/releases/latest')
})

test('keys open on 20 Nov KST or with the preview flag', () => {
  assert.equal(isHanpanOpen(new Date('2026-11-19T14:59:59Z'), ''), false)
  assert.equal(isHanpanOpen(new Date('2026-11-19T15:00:00Z'), ''), true)
  assert.equal(isHanpanOpen(new Date('2026-11-10T00:00:00Z'), '?preview=hanpan'), true)
  assert.equal(isHanpanOpen(new Date('2026-11-10T00:00:00Z'), '?lang=en&preview=hanpan'), true)
  assert.equal(isHanpanOpen(new Date('2026-11-10T00:00:00Z'), '?preview=other'), false)
})

test('row labels follow the spec table', () => {
  // 받은 날은 한국 날짜로 센다: UTC 11/19 16:00 = KST 11/20 01:00
  const issued = keyRowView(row({ issued_at: '2026-11-19T16:00:00.000Z' }))
  assert.deepEqual(issued, { label: '등록 전', dates: ['받은 날 11/20'], canRevoke: true })

  const usb = keyRowView(
    row({
      status: 'active',
      device_type: 'usb',
      activated_at: '2026-11-20T03:00:00.000Z',
      last_seen_on: '2026-11-25',
    }),
  )
  assert.deepEqual(usb, {
    label: 'USB · 사용 중',
    dates: ['받은 날 11/20', '등록 11/20', '마지막 확인 11/25'],
    canRevoke: true,
  })

  const pc = keyRowView(row({ status: 'active', device_type: 'pc', activated_at: '2026-11-21T03:00:00.000Z' }))
  assert.equal(pc.label, '이 PC · 사용 중')
  // 아직 상태 확인이 오지 않았으면 마지막 확인은 뺀다
  assert.deepEqual(pc.dates, ['받은 날 11/20', '등록 11/21'])

  const revoked = keyRowView(
    row({ status: 'revoked', device_type: 'usb', activated_at: '2026-11-20T03:00:00.000Z', revoked_at: '2026-11-21T03:00:00.000Z' }),
  )
  assert.deepEqual(revoked, { label: '폐기됨', dates: ['받은 날 11/20', '폐기 11/21'], canRevoke: false })
})

test('the n / 3 count leaves out revoked keys', () => {
  assert.equal(liveKeyCount([row({}), row({ status: 'active' }), row({ status: 'revoked' })]), 2)
  assert.equal(liveKeyCount([]), 0)
})

const MB = 1024 * 1024
const release015 = {
  tag_name: 'v0.15.0',
  assets: [
    { name: 'Hanpan-Setup-0.15.0.exe.blockmap', size: 200_000, browser_download_url: 'https://x/blockmap' },
    { name: 'latest.yml', size: 400, browser_download_url: 'https://x/latest.yml' },
    { name: 'Hanpan-0.15.0-arm64.dmg', size: 210 * MB, browser_download_url: 'https://x/dmg' },
    { name: 'Hanpan-Setup-0.15.0.exe', size: 198 * MB + 1234, browser_download_url: 'https://x/Hanpan-Setup-0.15.0.exe' },
  ],
}

test('picks the setup exe and skips the blockmap', () => {
  assert.deepEqual(pickWindowsAsset(release015), {
    url: 'https://x/Hanpan-Setup-0.15.0.exe',
    version: '0.15.0',
    sizeMb: 198,
  })
})

test('no exe in the release falls back to null', () => {
  assert.equal(pickWindowsAsset({ tag_name: 'v0.15.0', assets: release015.assets.filter((a) => !a.name.endsWith('.exe')) }), null)
  assert.equal(pickWindowsAsset(null), null)
  assert.equal(pickWindowsAsset({ message: 'API rate limit exceeded' }), null)
  assert.equal(pickWindowsAsset('nope'), null)
  // 주소가 https가 아니면 쓰지 않는다
  assert.equal(
    pickWindowsAsset({ tag_name: 'v1', assets: [{ name: 'Hanpan-Setup-1.exe', size: MB, browser_download_url: 'javascript:alert(1)' }] }),
    null,
  )
})

test('issue errors read like the spec', () => {
  assert.equal(issueErrorText(429, 'limit'), '보안키는 3개까지 받을 수 있습니다. 쓰지 않는 키를 폐기하면 새로 받을 수 있습니다.')
  assert.equal(issueErrorText(429, 'too-many'), '오늘은 더 받을 수 없습니다. 내일 다시 시도해 주세요.')
  assert.equal(issueErrorText(400, 'terms'), '한판 이용 조건이 바뀌었습니다. 페이지를 새로 고친 뒤 다시 동의해 주세요.')
  assert.equal(issueErrorText(403, 'not-open'), '보안키는 11월 20일부터 받을 수 있습니다.')
  assert.equal(issueErrorText(401, 'unauthorized'), '로그인이 끝났습니다. 다시 로그인해 주세요.')
  assert.equal(issueErrorText(500, ''), '보안키를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
  assert.equal(issueErrorText(0, 'network'), '보안키를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
})

/* ---------- 광고성 정보 수신 동의(설계 10장) ---------- */

test('the consent text version is the launch date', () => {
  assert.equal(MARKETING_TEXT_VERSION, '2026-11-20')
})

test('the result text names the sender, the action and the date', () => {
  assert.match(consentResultText('agree', '2026-11-20T03:00:00.000Z'), /TEN AI.*2026년 11월 20일/s)
  // 한국 날짜로 센다: UTC 11/19 16:00 = KST 11/20 01:00
  assert.match(consentResultText('agree', '2026-11-19T16:00:00.000Z'), /2026년 11월 20일/)
  assert.doesNotMatch(consentResultText('agree', '2026-11-20T03:00:00.000Z'), /오늘/)
  assert.match(consentResultText('agree', '2026-11-20T03:00:00.000Z'), /처리 내용: 광고성 정보 수신 동의$/m)
  assert.match(consentResultText('refuse', '2026-11-20T03:00:00.000Z'), /처리 내용: 광고성 정보 수신 거부$/m)
  assert.match(consentResultText('withdraw', '2026-11-20T03:00:00.000Z'), /처리 내용: 광고성 정보 수신 동의 철회$/m)
  assert.match(consentResultText('agree', '2026-11-20T03:00:00.000Z'), /^처리 결과: /m)
})

test('the result text shows each consent on its own line when the state is given', () => {
  const text = consentResultText('agree', '2026-11-20T03:00:00.000Z', { promoUse: true, emailAds: false })
  assert.match(text, /^· 홍보·광고 목적의 개인정보 이용 동의: 동의함$/m)
  assert.match(text, /^· 광고성 정보 수신 동의 \(이메일\): 동의하지 않음$/m)
  // 줄마다 따로 번역되도록 한 줄에 한 문장
  assert.ok(text.split('\n').every((line) => line.trim().length > 0))
})

test('kstLongDate writes a Korean calendar date', () => {
  assert.equal(kstLongDate('2026-11-20T03:00:00.000Z'), '2026년 11월 20일')
  assert.equal(kstLongDate('2026-12-31T15:00:00+00:00'), '2027년 1월 1일')
  assert.equal(kstLongDate('nope'), null)
})

test('the action follows what changed', () => {
  const s = (promoUse: boolean, emailAds: boolean) => ({ promoUse, emailAds })
  // 처음 고를 때
  assert.equal(consentAction(null, s(true, true)), 'agree')
  assert.equal(consentAction(null, s(true, false)), 'agree')
  assert.equal(consentAction(null, s(false, false)), 'refuse')
  // 이미 고른 뒤
  assert.equal(consentAction(s(false, false), s(false, true)), 'agree')
  assert.equal(consentAction(s(true, true), s(true, false)), 'withdraw')
  assert.equal(consentAction(s(true, false), s(false, false)), 'withdraw')
  assert.equal(consentAction(s(false, false), s(false, false)), 'refuse')
})

test('the last change of each consent comes from the log', () => {
  const log = [
    { promo_use: true, email_ads: true, created_at: '2026-11-20T03:00:00.000Z' },
    { promo_use: true, email_ads: false, created_at: '2026-11-22T03:00:00.000Z' },
    { promo_use: true, email_ads: false, created_at: '2026-11-23T03:00:00.000Z' },
  ]
  assert.deepEqual(lastChangedAt(log), {
    promoUse: '2026-11-20T03:00:00.000Z',
    emailAds: '2026-11-22T03:00:00.000Z',
  })
  assert.deepEqual(lastChangedAt([]), { promoUse: null, emailAds: null })
  // 순서가 섞여 와도 시각 순으로 본다
  assert.deepEqual(lastChangedAt([log[1], log[0]]), {
    promoUse: '2026-11-20T03:00:00.000Z',
    emailAds: '2026-11-22T03:00:00.000Z',
  })
})

test('closing the card hides it for 7 days in this browser', () => {
  assert.equal(CONSENT_CARD_SNOOZE_MS, 7 * 24 * 3600 * 1000)
  const closed = Date.parse('2026-11-20T03:00:00.000Z')
  assert.equal(isCardSnoozed(String(closed), new Date(closed + CONSENT_CARD_SNOOZE_MS - 1)), true)
  assert.equal(isCardSnoozed(String(closed), new Date(closed + CONSENT_CARD_SNOOZE_MS)), false)
  assert.equal(isCardSnoozed(null, new Date(closed)), false)
  assert.equal(isCardSnoozed('garbage', new Date(closed)), false)
})

/* ---------- 고침 1차(리뷰) ---------- */

test('data-store.js and hanpan-member.js use one text version', async () => {
  const shared = await import('../../marketing-consent.js')
  assert.equal(MARKETING_TEXT_VERSION, shared.MARKETING_TEXT_VERSION)
  // data-store.js 는 브라우저 전용이라 불러올 수 없다 — 글로 읽어 같은 곳에서 가져오는지 본다
  const { readFile } = await import('node:fs/promises')
  const src = await readFile(new URL('../../data-store.js', import.meta.url), 'utf8')
  assert.match(src, /import \{[^}]*\bMARKETING_TEXT_VERSION\b[^}]*\} from '\.\/marketing-consent\.js'/)
  assert.doesNotMatch(src, /const MARKETING_TEXT_VERSION\s*=/)
  // 서버는 'YYYY-MM-DD' 모양만 받는다
  assert.match(shared.MARKETING_TEXT_VERSION, /^\d{4}-\d{2}-\d{2}$/)
})

test('a signup counts as recorded only when the server stored the values that were sent', async () => {
  const { signupConsentStored } = await import('../../marketing-consent.js')
  const user = (m: Record<string, unknown> | null) => ({ id: 'u', identities: [{}], user_metadata: m })
  assert.equal(signupConsentStored(user({ marketing_promo_use: true, marketing_email_ads: true }), true, true), true)
  assert.equal(signupConsentStored(user({ marketing_promo_use: false, marketing_email_ads: true }), false, true), true)
  // 확인 전 주소로 다시 가입: 같은 사용자가 오지만 메타데이터에 동의 값이 없다(2026-11-06 재현)
  assert.equal(signupConsentStored(user({ email: 'a@b', email_verified: false }), true, true), false)
  // 앞선 가입과 다른 값을 보냈다면 이번 선택은 기록되지 않았다
  assert.equal(signupConsentStored(user({ marketing_promo_use: true, marketing_email_ads: true }), false, true), false)
  assert.equal(signupConsentStored(user({ marketing_promo_use: 'true', marketing_email_ads: true }), true, true), false)
  assert.equal(signupConsentStored(null, true, true), false)
  assert.equal(signupConsentStored(user(null), true, true), false)
  // 메일 확인을 마친 주소로 다시 가입: GoTrue 는 identities 가 빈 가짜 사용자에
  // 방금 보낸 메타데이터를 그대로 담아 돌려준다 — 기록은 없다
  const echoed = { marketing_promo_use: true, marketing_email_ads: true }
  assert.equal(signupConsentStored({ id: 'u', identities: [], user_metadata: echoed }, true, true), false)
  assert.equal(signupConsentStored({ id: 'u', user_metadata: echoed }, true, true), false)
})
