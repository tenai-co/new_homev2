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
