/* =====================================================================
   한판 영역 — 회원 페이지(membership.html)의 내려받기 · 보안키 발급/목록/폐기
   광고성 정보 수신 동의 — '내 정보'의 동의 카드 · 두 동의 칸 · 처리 결과 팝업
   ---------------------------------------------------------------------
   설계: docs/superpowers/specs/2026-11-06-hanpan-keyserver-design.md 9장, 10장

   이 파일은 두 부분이다.
     1) 순수 함수와 상수 (export) — Node 시험(tests/hanpan-keys/member-view.test.ts)이
        그대로 가져다 쓴다. 불러올 때 document·window 에 손대지 않는다.
     2) 화면 연결 — 맨 아래에서 `typeof document !== 'undefined'` 일 때만 돈다.
        그래서 파일 하나로 브라우저 모듈과 시험 대상을 겸한다.

   site.js 는 다른 사람이 자주 고치는 큰 파일이라 건드리지 않는다.
   로그인 상태는 TenStore.onMemberAuthChange 로 따로 듣는다.
   ===================================================================== */

/* ---------- 상수 ---------- */

// 서버 HANPAN_OPEN_AT 과 같은 값. 공개일이 바뀌면 둘을 함께 고친다(설계 9-8).
export const HANPAN_OPEN_FROM = '2026-11-20T00:00:00+09:00'
// 화면에 보인 이용 조건의 판. 서버 HANPAN_TERMS_VERSION 과 다르면 400 terms.
export const HANPAN_TERMS_VERSION = '2026-11-20'
// 한판 이용 조건 글(설계 11-2). 페이지는 Task 9에서 생긴다.
export const HANPAN_TERMS_URL = '/hanpan-terms'
export const RELEASES_PAGE = 'https://github.com/tenaico/hanpan/releases/latest'
const RELEASES_API = 'https://api.github.com/repos/tenaico/hanpan/releases/latest'
// 설치 전 고지(설계 9-7, D13). 고지를 하지 않기로 하면 false 로 바꾼다.
export const HANPAN_INSTALL_NOTICE = true
export const HANPAN_KEY_LIMIT = 3

/* ---------- 순수 함수 ---------- */

/** 지금 한판 영역을 열어 보일지. 공개 시각이 지났거나 주소에 ?preview=hanpan 이 있으면 참. */
export function isHanpanOpen(now, search) {
  const q = new URLSearchParams(String(search || ''))
  if (q.get('preview') === 'hanpan') return true
  return now.getTime() >= Date.parse(HANPAN_OPEN_FROM)
}

const KST_MS = 9 * 3600 * 1000

/** 시각(timestamptz 글자)을 한국 날짜 'M/D' 로. 읽지 못하면 null. */
function kstMonthDay(ts) {
  const t = Date.parse(String(ts || ''))
  if (!Number.isFinite(t)) return null
  const d = new Date(t + KST_MS)
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
}

/** 날짜(date 글자 'YYYY-MM-DD', 이미 한국 날짜)를 'M/D' 로. */
function plainMonthDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''))
  return m ? `${+m[2]}/${+m[3]}` : null
}

/** 키 한 줄에 보일 글(설계 9-4 표). */
export function keyRowView(row) {
  const dates = []
  const push = (label, value) => { if (value) dates.push(`${label} ${value}`) }
  push('받은 날', kstMonthDay(row.issued_at))
  if (row.status === 'revoked') {
    push('폐기', kstMonthDay(row.revoked_at))
    return { label: '폐기됨', dates, canRevoke: false }
  }
  if (row.status === 'active') {
    push('등록', kstMonthDay(row.activated_at))
    push('마지막 확인', plainMonthDay(row.last_seen_on))
    const where = row.device_type === 'pc' ? '이 PC' : 'USB'
    return { label: `${where} · 사용 중`, dates, canRevoke: true }
  }
  return { label: '등록 전', dates, canRevoke: true }
}

/** "보안키 n / 3" 의 n — 폐기하지 않은 키 수. */
export function liveKeyCount(rows) {
  return (rows || []).filter((r) => r && r.status !== 'revoked').length
}

/** GitHub 최신 릴리스에서 Windows 설치 파일을 고른다. 없으면 null. */
export function pickWindowsAsset(release) {
  if (!release || typeof release !== 'object' || !Array.isArray(release.assets)) return null
  const asset = release.assets.find(
    (a) => a && typeof a.name === 'string' && /^Hanpan-Setup-.*\.exe$/.test(a.name),
  )
  if (!asset || typeof asset.browser_download_url !== 'string' || !/^https:\/\//.test(asset.browser_download_url)) {
    return null
  }
  const fromTag = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : ''
  const fromName = (/^Hanpan-Setup-(.+)\.exe$/.exec(asset.name) || [])[1] || ''
  const size = Number(asset.size)
  return {
    url: asset.browser_download_url,
    version: fromTag || fromName,
    sizeMb: Number.isFinite(size) && size > 0 ? Math.round(size / (1024 * 1024)) : 0,
  }
}

/** [보안키 받기] 실패 문구(설계 9-5 표). */
export function issueErrorText(status, error) {
  if (status === 429 && error === 'limit') return '보안키는 3개까지 받을 수 있습니다. 쓰지 않는 키를 폐기하면 새로 받을 수 있습니다.'
  if (status === 429 && error === 'too-many') return '오늘은 더 받을 수 없습니다. 내일 다시 시도해 주세요.'
  if (status === 400 && error === 'terms') return '한판 이용 조건이 바뀌었습니다. 페이지를 새로 고친 뒤 다시 동의해 주세요.'
  if (status === 403 && error === 'not-open') return '보안키는 11월 20일부터 받을 수 있습니다.'
  if (status === 401) return '로그인이 끝났습니다. 다시 로그인해 주세요.'
  return '보안키를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.'
}


/* ---------- 광고성 정보 수신 동의 (설계 10장) ----------
   두 동의는 법이 다르다(개인정보 보호법 제22조①7호, 정보통신망법 제50조①).
   어느 화면에서나 칸 두 개로 따로 고르고, 한 단추로 둘을 함께 받지 않는다. */

// 화면에 보인 동의 글의 판. data-store.js 와 같은 값을 쓰도록 marketing-consent.js 한 곳에 둔다.
export { MARKETING_TEXT_VERSION } from './marketing-consent.js'
// 카드의 [닫기]: 이 브라우저에서 7일 동안 다시 띄우지 않는다.
export const CONSENT_CARD_SNOOZE_MS = 7 * 24 * 3600 * 1000

const CONSENT_NAMES = {
  promoUse: '홍보·광고 목적의 개인정보 이용 동의',
  emailAds: '광고성 정보 수신 동의 (이메일)',
}

/** 시각을 한국 날짜 '2026년 11월 20일' 로. 읽지 못하면 null. */
export function kstLongDate(ts) {
  const t = Date.parse(String(ts || ''))
  if (!Number.isFinite(t)) return null
  const d = new Date(t + KST_MS)
  return `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`
}

/** 무엇을 처리했는지. prev 가 없으면(처음 고름) 하나라도 켜면 동의, 아니면 거부.
 *  이미 고른 뒤에는 켜 있던 것을 하나라도 끄면 철회, 새로 켜면 동의, 그 밖에는 거부. */
export function consentAction(prev, next) {
  const on = !!(next && (next.promoUse || next.emailAds))
  if (!prev) return on ? 'agree' : 'refuse'
  if ((prev.promoUse && !next.promoUse) || (prev.emailAds && !next.emailAds)) return 'withdraw'
  if ((!prev.promoUse && next.promoUse) || (!prev.emailAds && next.emailAds)) return 'agree'
  return on ? 'agree' : 'refuse'
}

const ACTION_LABELS = {
  agree: '광고성 정보 수신 동의',
  refuse: '광고성 정보 수신 거부',
  withdraw: '광고성 정보 수신 동의 철회',
}

/** 처리 결과 팝업 글(설계 10-1). 전송자, 처리 내용, 한국어 날짜, 처리 결과를 담는다. 광고는 넣지 않는다.
 *  state({ promoUse, emailAds })를 주면 두 동의의 지금 상태를 한 줄씩 덧붙인다.
 *  화면은 한 줄을 한 문단으로 그린다(영어 사전이 줄마다 찾도록). */
export function consentResultText(action, processedAt, state) {
  const lines = [
    '전송자: TEN AI',
    `처리 내용: ${ACTION_LABELS[action] || ACTION_LABELS.agree}`,
    `처리 일자: ${kstLongDate(processedAt) || kstLongDate(new Date().toISOString())}`,
    '처리 결과: 요청하신 내용이 정상 처리되었습니다.',
  ]
  if (state) {
    lines.push(`· ${CONSENT_NAMES.promoUse}: ${state.promoUse ? '동의함' : '동의하지 않음'}`)
    lines.push(`· ${CONSENT_NAMES.emailAds}: ${state.emailAds ? '동의함' : '동의하지 않음'}`)
  }
  lines.push('트렌드 메일은 두 동의가 모두 되어 있을 때만 보냅니다.')
  lines.push("언제든 회원 페이지 '내 정보'에서 바꿀 수 있습니다.")
  return lines.join('\n')
}

/** 이력(marketing_consent_log 행)에서 동의마다 마지막으로 값이 바뀐 시각. 없으면 null. */
export function lastChangedAt(log) {
  const rows = (log || [])
    .filter((r) => r && Number.isFinite(Date.parse(r.created_at)))
    .slice()
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
  const out = { promoUse: null, emailAds: null }
  let prev = null
  for (const r of rows) {
    if (!prev || prev.promo_use !== r.promo_use) out.promoUse = r.created_at
    if (!prev || prev.email_ads !== r.email_ads) out.emailAds = r.created_at
    prev = r
  }
  return out
}

/** 카드를 [닫기]로 숨긴 지 7일이 안 됐는지. stored 는 닫은 시각(ms) 글자. */
export function isCardSnoozed(stored, now) {
  const closed = Number(stored)
  if (!stored || !Number.isFinite(closed)) return false
  return now.getTime() < closed + CONSENT_CARD_SNOOZE_MS
}

/* ---------- 화면 연결 (브라우저에서만) ---------- */

if (typeof document !== 'undefined') {
  mountHanpan()
  mountMarketingConsent()
}

/* 알림: site.js 의 showToast 는 모듈 안이라 닿지 않는다. 같은 #toast 를 쓴다. */
let toastTimer
function toast(msg) {
  const el = document.getElementById('toast')
  if (!el) return
  el.textContent = msg
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200)
}

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
))

function mountHanpan() {
  const root = document.getElementById('hanpanRoot')
  const store = window.TenStore
  if (!root || !store) return

  const state = {
    memberId: undefined,   // undefined: 아직 모름, null: 로그인 전
    keys: null,            // 마지막으로 읽은 키 목록
    listError: false,
    issuing: false,
    termsChecked: false,
    savedKeyText: null,    // 이번 방문에 받은 키 파일 글 — [다시 저장]용
    release: undefined,    // undefined: 아직 안 물음, null: 실패
  }

  function saveKeyFile(text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'hanpan.key'
    a.hidden = true
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  }

  /* --- 그리기 --- */

  function placeholderHtml() {
    return '<p class="hanpan-soon">11월 20일 공개</p>'
  }

  function guestHtml() {
    return (
      '<p class="hanpan-intro">무료 AI 오피스. Windows판은 tenai.kr 보안키로 켜집니다.</p>' +
      '<button type="button" class="btn-primary" data-hanpan="login">로그인하고 한판 받기</button>'
    )
  }

  function downloadHtml() {
    const asset = state.release || null
    const href = asset ? asset.url : RELEASES_PAGE
    const meta = ['Windows 10·11']
    if (asset && asset.version) meta.push(asset.version)
    if (asset && asset.sizeMb) meta.push(`${asset.sizeMb}MB`)
    const notice = HANPAN_INSTALL_NOTICE
      ? '<div class="hanpan-notice">' +
          '<p>한판이 tenai.kr에 보내는 정보: 보안키 번호, 기기 번호의 해시값, 마지막 사용일(하루 한 번 확인)</p>' +
          '<p>용도: 보안키 확인과 회원당 3개 제한 / 문서 내용과 AI 대화는 보내지 않습니다</p>' +
          '<p>지우는 방법: Windows 설정 → 앱 → 설치된 앱 → 한판 → 제거</p>' +
        '</div>'
      : ''
    const label = HANPAN_INSTALL_NOTICE ? '위 내용에 동의하고 한판 받기' : '한판 받기'
    return (
      notice +
      '<div class="hanpan-dl-row">' +
        `<a class="btn-primary hanpan-dl" href="${esc(href)}" rel="noopener">` +
          `<span class="hanpan-dl-main"><span aria-hidden="true">⬇</span> <span>${label}</span></span>` +
          `<span class="hanpan-dl-meta" translate="no">${esc(meta.join(' · '))}</span>` +
        '</a>' +
        `<a class="hanpan-other" href="${RELEASES_PAGE}" target="_blank" rel="noopener">Mac(베타)·다른 버전 ↗</a>` +
      '</div>' +
      '<p class="hanpan-hint">Windows 보호 화면이 뜨면 [추가 정보] → [실행]을 누르세요.</p>' +
      '<p class="hanpan-mobile-note">설치파일과 보안키는 한판을 쓸 PC에서 받으세요</p>'
    )
  }

  function keyListHtml() {
    if (state.listError) return '<p class="hanpan-empty">보안키 목록을 읽지 못했습니다. 페이지를 새로 고쳐 주세요.</p>'
    if (!state.keys) return '<p class="hanpan-empty">보안키 목록을 읽는 중입니다.</p>'
    if (!state.keys.length) return '<p class="hanpan-empty">아직 받은 보안키가 없습니다.</p>'
    return (
      '<ul class="hanpan-keys">' +
      state.keys.map((row) => {
        const v = keyRowView(row)
        return (
          `<li class="hanpan-key${row.status === 'revoked' ? ' is-revoked' : ''}">` +
            `<span class="hanpan-key-label">${esc(v.label)}</span>` +
            `<span class="hanpan-key-dates">${v.dates.map((d) => `<span>${esc(d)}</span>`).join('<span aria-hidden="true"> · </span>')}</span>` +
            (v.canRevoke
              ? `<button type="button" class="btn-secondary hanpan-revoke" data-hanpan="revoke" data-key-id="${esc(row.key_id)}">폐기</button>`
              : '<span class="hanpan-revoke-gap"></span>') +
          '</li>'
        )
      }).join('') +
      '</ul>'
    )
  }

  function savedHtml() {
    if (!state.savedKeyText) return ''
    return (
      '<div class="hanpan-saved" role="status">' +
        '<p>hanpan.key를 저장했습니다. 한판 첫 화면에서 이 파일을 고르세요. 파일을 잃어버렸으면 이 키를 폐기하고 새로 받으세요.</p>' +
        '<button type="button" class="btn-secondary" data-hanpan="resave">다시 저장</button>' +
      '</div>'
    )
  }

  function memberHtml() {
    const count = state.keys ? liveKeyCount(state.keys) : 0
    const canIssue = state.termsChecked && !state.issuing && !!state.keys
    return (
      downloadHtml() +
      '<div class="hanpan-keys-box">' +
        '<div class="hanpan-keys-head">' +
          `<h3 class="hanpan-keys-title">보안키 ${count} / ${HANPAN_KEY_LIMIT}</h3>` +
          '<div class="hanpan-issue">' +
            '<label class="hanpan-terms">' +
              `<input type="checkbox" data-hanpan="terms"${state.termsChecked ? ' checked' : ''}> ` +
              `<span data-i18n="hanpanTermsLabel">[필수] 한판 이용 조건에 동의합니다 (<a href="${HANPAN_TERMS_URL}" target="_blank" rel="noopener">보기</a>)</span>` +
            '</label>' +
            `<button type="button" class="btn-primary" data-hanpan="issue"${canIssue ? '' : ' disabled'}${state.issuing ? ' aria-busy="true"' : ''}>+ 보안키 받기</button>` +
          '</div>' +
        '</div>' +
        savedHtml() +
        keyListHtml() +
        '<div class="hanpan-guide">' +
          '<p>처음이라면 ① 한판 설치 ② 보안키 받기 ③ 한판을 켜고 hanpan.key 고르기</p>' +
          '<p>USB에 두기를 권합니다. 보안키는 회원당 3개까지 받을 수 있습니다.</p>' +
          '<p>등록하면 보안키 번호와 마지막 사용일이 tenai.kr에 기록됩니다.</p>' +
        '</div>' +
      '</div>'
    )
  }

  function render() {
    let body
    if (!isHanpanOpen(new Date(), location.search)) body = placeholderHtml()
    else if (state.memberId === undefined) body = ''
    else if (!state.memberId) body = guestHtml()
    else body = memberHtml()
    root.innerHTML = body
  }

  /* --- 자료 읽기 --- */

  async function loadKeys() {
    try {
      state.keys = await store.listHanpanKeys()
      state.listError = false
    } catch (e) {
      console.warn('[hanpan] 보안키 목록 실패', e)
      state.listError = true
    }
    render()
  }

  async function loadRelease() {
    if (state.release !== undefined) return
    state.release = null
    try {
      const res = await fetch(RELEASES_API, { headers: { Accept: 'application/vnd.github+json' } })
      state.release = res.ok ? pickWindowsAsset(await res.json()) : null
    } catch (e) {
      state.release = null   // 시간당 60회 제한 등 — 릴리스 페이지로 건다
    }
    render()
  }

  /* --- 동작 --- */

  async function issue() {
    if (state.issuing || !state.termsChecked) return
    state.issuing = true
    render()
    try {
      const r = await store.issueHanpanKey(HANPAN_TERMS_VERSION)
      if (r.ok) {
        state.savedKeyText = r.text
        saveKeyFile(r.text)
        await loadKeys()
      } else {
        toast(issueErrorText(r.status, r.error))
      }
    } finally {
      state.issuing = false
      render()
    }
  }

  const dialog = document.getElementById('hanpanRevokeDialog')
  let revokeTarget = null

  function askRevoke(keyId) {
    revokeTarget = keyId
    if (dialog && typeof dialog.showModal === 'function') dialog.showModal()
    else if (window.confirm('이 보안키를 폐기할까요? 이 키로 등록한 한판은 다음 확인 때(하루 안) 잠깁니다. 폐기한 키는 되살릴 수 없고, 새 키를 받아 다시 등록해야 합니다.')) revoke()
  }

  async function revoke() {
    const keyId = revokeTarget
    revokeTarget = null
    if (!keyId) return
    const r = await store.revokeHanpanKey(keyId)
    if (r.ok) {
      await loadKeys()
      toast('보안키를 폐기했습니다.')
    } else if (r.status === 401) {
      toast('로그인이 끝났습니다. 다시 로그인해 주세요.')
    } else {
      toast('보안키를 폐기하지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
    }
  }

  if (dialog) {
    dialog.addEventListener('close', () => {
      if (dialog.returnValue === 'revoke') revoke()
      else revokeTarget = null
      dialog.returnValue = ''
    })
  }

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-hanpan]')
    if (!el || !root.contains(el)) return
    const act = el.dataset.hanpan
    if (act === 'login') {
      const panel = document.getElementById('loginPanel')
      if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' })
      const email = document.getElementById('mlEmail')
      if (email) setTimeout(() => email.focus({ preventScroll: true }), 300)
    } else if (act === 'issue') {
      issue()
    } else if (act === 'resave') {
      if (state.savedKeyText) saveKeyFile(state.savedKeyText)
    } else if (act === 'revoke') {
      askRevoke(el.dataset.keyId)
    }
  })

  root.addEventListener('change', (e) => {
    const el = e.target.closest('[data-hanpan="terms"]')
    if (!el) return
    state.termsChecked = el.checked
    const btn = root.querySelector('[data-hanpan="issue"]')
    if (btn) btn.disabled = !(state.termsChecked && !state.issuing && state.keys)
  })

  /* --- 로그인 상태 --- */

  function onAuth(memberId) {
    const id = memberId || null
    if (id === state.memberId) return
    state.memberId = id
    state.keys = null
    state.listError = false
    state.savedKeyText = null
    state.termsChecked = false
    render()
    if (id && isHanpanOpen(new Date(), location.search)) {
      loadKeys()
      loadRelease()
    }
  }

  render()
  if (store.mode === 'supabase' && typeof store.onMemberAuthChange === 'function') {
    store.onMemberAuthChange(onAuth)
  } else {
    onAuth(null)
  }
}

/* ---------- 광고성 정보 수신 동의 화면 ----------
   '내 정보'(#memberProfileView) 안의 #marketingConsentRoot 에 그린다.
     - 아직 고른 적이 없으면(행 없음) 카드: 두 칸(처음엔 해제) + [저장] · [닫기]
       [저장]은 체크한 그대로 기록한다(둘 다 비우면 "받지 않음"). [닫기]는 기록하지 않고
       이 브라우저에서 7일 동안 숨긴다. 내려받기·보안키 발급과는 무관하다.
     - 그 밖에는 두 동의를 따로 켜고 끄는 칸 둘과 각각 마지막으로 바꾼 날.
   처리할 때마다 결과 팝업(#consentResultDialog)을 띄운다. 가입 폼에서 체크하고 가입한 경우는
   data-store.js 의 signUpMember 가 띄우는 'tenai:marketing-signup' 사건을 받아 띄운다. */

const CARD_CLOSED_KEY = 'tenai_consent_card_closed:'

function consentItemHtml(key, id, checked, opts) {
  const role = opts.switches ? ' role="switch"' : ''
  const dis = opts.disabled ? ' disabled' : ''
  const head =
    `<label class="consent-check" for="${id}">` +
      `<input type="checkbox" id="${id}" data-consent="${key}"${role}${checked ? ' checked' : ''}${dis}> ` +
      `<span class="consent-name">[선택] ${CONSENT_NAMES[key]}</span>` +
    '</label>'
  const body = key === 'promoUse'
    ? '<p class="consent-purpose">목적: TEN AI의 광고성 정보(트렌드 메일, 제품·행사 안내) 발송</p>' +
      '<p class="consent-detail">항목: 이메일, 이름 / 보유: 동의를 철회하거나 탈퇴할 때까지</p>'
    : '<p class="consent-detail">TEN AI가 AI 트렌드 메일과 제품·행사 안내 같은 광고성 정보를 이메일로 보냅니다.</p>'
  const date = opts.dateText ? `<p class="consent-date">${esc(opts.dateText)}</p>` : ''
  return `<div class="consent-item">${head}${body}${date}</div>`
}

function mountMarketingConsent() {
  const store = window.TenStore
  if (!store || store.mode !== 'supabase') return
  const root = document.getElementById('marketingConsentRoot')
  const dialog = document.getElementById('consentResultDialog')

  const state = {
    memberId: undefined,
    consent: undefined,   // undefined: 읽는 중, null: 아직 고른 적 없음
    log: [],
    loadError: false,
    saving: false,
    closedNow: false,     // localStorage 를 못 쓰는 브라우저에서 이번 방문만이라도 숨긴다
  }

  /* --- 결과 팝업 --- */

  function showResult(action, processedAt, next, lead) {
    const text = consentResultText(action, processedAt, next)
    if (!dialog || typeof dialog.showModal !== 'function') {
      window.alert((lead ? lead + '\n\n' : '') + text)
      return
    }
    const leadEl = dialog.querySelector('#consentResultLead')
    if (leadEl) {
      leadEl.textContent = lead || ''
      leadEl.hidden = !lead
    }
    const body = dialog.querySelector('#consentResultBody')
    if (body) {
      body.innerHTML = text.split('\n')
        .map((line) => `<p${line.startsWith('· ') ? ' class="consent-result-state"' : ''}>${esc(line)}</p>`)
        .join('')
    }
    if (dialog.open) dialog.close()
    dialog.showModal()
  }

  window.addEventListener('tenai:marketing-signup', (e) => {
    const d = e.detail || {}
    const next = { promoUse: !!d.promoUse, emailAds: !!d.emailAds }
    const lead = d.needsEmailConfirm
      ? '가입 신청이 끝났습니다. 이메일로 보낸 인증 링크를 확인한 뒤 로그인해 주세요.'
      : '회원가입이 완료되었습니다.'
    showResult(consentAction(null, next), d.processedAt, next, lead)
  })

  if (!root) return

  /* --- 그리기 --- */

  function cardSnoozed() {
    if (state.closedNow) return true
    try {
      return isCardSnoozed(localStorage.getItem(CARD_CLOSED_KEY + state.memberId), new Date())
    } catch (e) {
      return false
    }
  }

  /* 아직 고른 적이 없을 때(행 없음)의 첫 선택 화면.
     - 숨기지 않았으면 카드: [저장] · [닫기]
     - [닫기]로 숨긴 뒤에는 '내 정보'에 같은 두 칸과 [저장]만 둔다(닫기 없음).
     어느 쪽이든 칸을 누르는 것만으로는 아무것도 기록하지 않는다. [저장]을 눌러야
     화면에 보이는 두 칸 그대로 기록한다(체크하지 않은 칸은 "받지 않음", 설계 10-1의 카드 규칙).
     그래서 회원이 [저장]으로 고르지 않은 것이 거부로 기록되는 일이 없다. */
  function cardHtml(snoozed) {
    const day = snoozed ? '아직 고르지 않았습니다' : ''
    return (
      `<div class="consent-card${snoozed ? ' is-first-choice' : ''}" role="group" aria-labelledby="consentCardTitle">` +
        `<h4 class="consent-title" id="consentCardTitle">${snoozed ? '광고성 정보 수신 (선택)' : '광고성 정보 수신 동의 (선택)'}</h4>` +
        '<p class="consent-lead">선택 동의 (동의하지 않아도 가입, 한판 내려받기, 보안키 발급에 제한이 없습니다)</p>' +
        consentItemHtml('promoUse', 'mcPromoUse', false, { disabled: state.saving, dateText: day }) +
        consentItemHtml('emailAds', 'mcEmailAds', false, { disabled: state.saving, dateText: day }) +
        "<p class=\"consent-foot\">언제든 회원 페이지 '내 정보'에서 철회할 수 있습니다.</p>" +
        '<p class="consent-foot">[저장]을 누르면 체크한 그대로 기록하고, 체크하지 않은 항목은 받지 않음으로 기록합니다.</p>' +
        '<div class="consent-actions">' +
          `<button type="button" class="btn-primary" data-consent-act="save"${state.saving ? ' disabled aria-busy="true"' : ''}>저장</button>` +
          (snoozed ? '' : `<button type="button" class="btn-secondary" data-consent-act="close"${state.saving ? ' disabled' : ''}>닫기</button>`) +
        '</div>' +
      '</div>'
    )
  }

  function dateText(key) {
    const c = state.consent
    if (!c) return '아직 고르지 않았습니다'
    const changed = lastChangedAt(state.log)[key] || (key === 'promoUse' ? c.promoUseAt : c.emailAdsAt) || c.updatedAt
    const day = kstLongDate(changed)
    return day ? `마지막 변경: ${day}` : ''
  }

  function settingsHtml() {
    const c = state.consent
    const opts = (key) => ({ switches: true, disabled: state.saving, dateText: dateText(key) })
    return (
      '<div class="consent-settings" role="group" aria-labelledby="consentSettingsTitle">' +
        '<h4 class="consent-title" id="consentSettingsTitle">광고성 정보 수신 (선택)</h4>' +
        consentItemHtml('promoUse', 'mpPromoUse', c.promoUse, opts('promoUse')) +
        consentItemHtml('emailAds', 'mpEmailAds', c.emailAds, opts('emailAds')) +
        '<p class="consent-note">트렌드 메일은 두 동의가 모두 켜져 있어야 보냅니다.</p>' +
      '</div>'
    )
  }

  function render() {
    let body = ''
    if (state.memberId && state.loadError) {
      body = '<p class="consent-empty">수신 동의 상태를 읽지 못했습니다. 페이지를 새로 고쳐 주세요.</p>'
    } else if (state.memberId && state.consent !== undefined) {
      // 행이 없으면 늘 첫 선택 화면(카드 규칙). 두 칸을 바로 켜고 끄는 화면은 행이 생긴 뒤에만 쓴다.
      body = state.consent === null ? cardHtml(cardSnoozed()) : settingsHtml()
    }
    root.innerHTML = body
    root.hidden = !body
  }

  /* --- 자료 --- */

  async function load() {
    try {
      const [consent, log] = await Promise.all([store.getMarketingConsent(), store.listMarketingConsentLog()])
      state.consent = consent
      state.log = log
      state.loadError = false
    } catch (e) {
      console.warn('[consent] 수신 동의 상태 실패', e)
      state.loadError = true
    }
    render()
  }

  async function save(next) {
    if (state.saving) return
    const prev = state.consent || null
    state.saving = true
    render()
    try {
      const r = await store.setMarketingConsent(next.promoUse, next.emailAds)
      state.saving = false
      await load()
      showResult(consentAction(prev, next), r.processedAt, next)
    } catch (e) {
      console.warn('[consent] 저장 실패', e)
      state.saving = false
      render()   // 칸을 저장된 상태로 되돌린다
      toast('수신 동의를 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.')
    }
  }

  function closeCard() {
    state.closedNow = true
    try { localStorage.setItem(CARD_CLOSED_KEY + state.memberId, String(Date.now())) } catch (e) { /* 이번 방문만 숨긴다 */ }
    render()
  }

  const checked = (id) => {
    const el = root.querySelector('#' + id)
    return !!(el && el.checked)
  }

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-consent-act]')
    if (!el || !root.contains(el)) return
    if (el.dataset.consentAct === 'save') save({ promoUse: checked('mcPromoUse'), emailAds: checked('mcEmailAds') })
    else if (el.dataset.consentAct === 'close') closeCard()
  })

  // '내 정보'의 두 칸: 하나를 바꾸면 그 하나만 바뀐 상태로 바로 저장한다
  root.addEventListener('change', (e) => {
    const el = e.target.closest('.consent-settings [data-consent]')
    if (!el) return
    save({ promoUse: checked('mpPromoUse'), emailAds: checked('mpEmailAds') })
  })

  function onAuth(memberId) {
    const id = memberId || null
    if (id === state.memberId) return
    state.memberId = id
    state.consent = undefined
    state.log = []
    state.loadError = false
    state.closedNow = false
    render()
    if (id) load()
  }

  render()
  if (typeof store.onMemberAuthChange === 'function') store.onMemberAuthChange(onAuth)
}
