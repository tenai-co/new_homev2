/* =====================================================================
   한판 보안키 목록 조회 — data-store.js 의 listHanpanKeys 가 쓰는 순수 함수
   ---------------------------------------------------------------------
   불러올 때 document·window 에 손대지 않는다(Node 통합 시험이 그대로 가져다 쓴다).
   ===================================================================== */

export const HANPAN_KEY_COLUMNS = 'key_id, status, issued_at, device_type, activated_at, revoked_at, last_seen_on';

/** 로그인한 회원 본인의 키만 받은 순서대로 읽는다.
 *  RLS 는 관리자에게 모든 회원의 행을 보여 주므로, 회원 페이지에서는 member_id 로 반드시 거른다.
 *  거르지 않으면 관리자 화면에 남의 키가 섞이고 "N / 3" 개수가 틀린다. */
export async function selectOwnHanpanKeys(client, memberId) {
    if (!memberId) return [];
    const { data, error } = await client.from('hanpan_keys')
        .select(HANPAN_KEY_COLUMNS)
        .eq('member_id', memberId)
        .order('issued_at', { ascending: true });
    if (error) throw error;
    // 폐기된 키는 뒤로 보낸다. 나머지 순서(받은 순)는 그대로 둔다(정렬은 안정적이다).
    return (data || []).slice().sort((a, b) =>
        (a.status === 'revoked' ? 1 : 0) - (b.status === 'revoked' ? 1 : 0));
}
