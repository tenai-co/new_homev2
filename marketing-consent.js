/* =====================================================================
   광고성 정보 수신 동의 — data-store.js 와 hanpan-member.js 가 함께 쓰는 값과 순수 함수
   ---------------------------------------------------------------------
   설계: docs/superpowers/specs/2026-11-06-hanpan-keyserver-design.md 10장
   불러올 때 document·window 에 손대지 않는다(Node 시험이 그대로 가져다 쓴다).
   ===================================================================== */

// 화면에 보인 동의 글의 판. 문구를 바꾸면 이 값 하나만 올린다.
// 서버(set_marketing_consent, handle_new_user_marketing)는 'YYYY-MM-DD' 모양만 받는다.
export const MARKETING_TEXT_VERSION = '2026-11-20'

/** 가입 응답의 사용자 메타데이터에 이번에 보낸 동의 값이 그대로 저장돼 있는지.
 *
 *  왜 보나: 이미 가입했지만 메일 확인을 하지 않은 주소로 다시 가입하면 GoTrue 는
 *  같은 사용자(identities 1개)를 돌려주지만 새 메타데이터를 저장하지 않는다.
 *  새 행이 생기지 않으므로 가입 트리거도 돌지 않아 동의가 기록되지 않는다.
 *  응답 메타데이터는 서버에 저장된 값이다. 보낸 값과 같을 때만 기록이 있다고 보고
 *  결과 팝업을 띄운다(2026-11-06 로컬에서 재현). */
export function signupConsentStored(user, promoUse, emailAds) {
  /* 이미 메일 확인을 마친 주소로 다시 가입하면 GoTrue 는 가짜 사용자를 돌려준다
     (identities 가 빈 배열이고, user_metadata 는 저장된 값이 아니라 방금 보낸 값 그대로).
     그때는 아무것도 기록되지 않았으므로 메타데이터를 믿지 않는다. */
  if (!user || typeof user !== 'object' || !Array.isArray(user.identities) || user.identities.length === 0) return false
  const meta = user.user_metadata
  if (!meta || typeof meta !== 'object') return false
  return meta.marketing_promo_use === !!promoUse && meta.marketing_email_ads === !!emailAds
}
