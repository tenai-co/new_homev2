-- =====================================================================
-- TEN AI — 한판 보안키 서버: 보안키 표 · 권한(RLS) · 잠금 함수
-- ---------------------------------------------------------------------
-- 실행 위치 (바로 열기):
--   https://supabase.com/dashboard/project/pjulgdlbgaobyvnfjzhe/sql/new
--   대시보드 > SQL Editor > New query > 아래 전체 붙여넣기 > Run
--
--   먼저 들어가 있어야 하는 것: supabase-membership.sql (is_admin(), profiles)
--   설계: docs/superpowers/specs/2026-11-06-hanpan-keyserver-design.md 7장
--
-- 실행 후 확인:
--   맨 끝 확인 쿼리에 여섯 줄(표 1 · 함수 5)이 보이면 끝.
--
-- ---------------------------------------------------------------------
-- 이 스크립트가 데이터에 미치는 영향
--
--   구분                               | 영향
--   ---------------------------------- | -----------------------------------
--   hanpan_keys 테이블                 | 새로 생성 (없을 때만)
--   hanpan_keys_member_idx 색인        | 새로 생성 (없을 때만)
--   "hanpan_keys own read" 정책        | 지우고 다시 만듦 (같은 내용)
--   hanpan_key_kst_date() 함수         | 새로 생성 / 같은 이름이면 교체
--   hanpan_issue_key() 함수            | 새로 생성 / 같은 이름이면 교체
--   hanpan_activate_key() 함수         | 새로 생성 / 같은 이름이면 교체
--   hanpan_key_status() 함수           | 새로 생성 / 같은 이름이면 교체
--   hanpan_revoke_key() 함수           | 새로 생성 / 같은 이름이면 교체
--   auth.users 의 회원 삭제            | 그 회원의 hanpan_keys 행도 함께 지워짐 (on delete cascade)
--   기존 테이블 · 함수 전부            | 건드리지 않음 (is_admin() 도 다시 정의하지 않음)
--
--   여러 번 실행해도 안전합니다 (if not exists / create or replace / drop policy if exists).
--   이미 쌓인 hanpan_keys 행은 지우거나 고치지 않습니다.
--
-- ---------------------------------------------------------------------
-- 보안 구조
--
--   hanpan_keys 는 RLS 를 켜고 읽기 정책 하나만 둔다:
--     로그인 회원은 본인 행만, 관리자(is_admin())는 모든 행을 읽는다.
--     익명(anon)은 정책이 없으므로 아무 행도 못 본다.
--   anon · authenticated 의 쓰기 권한(insert · update · delete 등)은 거둔다.
--   → 회원 화면은 자기 키 목록을 읽기만 하고, 쓰기는 아래 네 함수로만 한다.
--
--   네 함수(발급 · 등록 · 상태 · 폐기)는 security definer 이고 search_path 를
--   public 으로 고정한다. Postgres 함수는 기본으로 누구나 부를 수 있으므로
--   public · anon · authenticated 의 실행 권한을 거두고 service_role 에게만 준다.
--   Edge Function(hanpan-keys)이 관리자 권한 클라이언트로 부른다.
--
--   발급 · 등록 · 폐기는 회원 번호로 트랜잭션 잠금(pg_advisory_xact_lock)을
--   먼저 건 다음 세고 쓴다. 같은 회원의 동시 요청이 3개 제한을 넘지 못하게
--   하려는 것이다. 상태 확인은 잠그지 않는다.
--
--   시각 열(issued_at · activated_at · revoked_at)은 밀리초로 잘라 쓴다.
--   JS Date 와 정밀도를 맞춰, 서명한 issuedAt · activatedAt 글자와 DB 값이
--   어긋나지 않게 하려는 것이다.
-- =====================================================================

-- 한 트랜잭션으로 묶는다: 함수를 만든 뒤 실행 권한을 거두기 전, 정책을 지운 뒤 다시 만들기 전의
-- 틈이 밖에서 보이지 않게 하려는 것이다. 중간에 오류가 나면 아무것도 바뀌지 않는다.
begin;

-- ---------- 1) 보안키 표 ----------
create table if not exists public.hanpan_keys (
  key_id        uuid primary key default gen_random_uuid(),           -- 보안키 번호(keyId)
  member_id     uuid not null references auth.users(id) on delete cascade, -- 회원 번호(memberId)
  kid           text not null,                                        -- 이 키의 모든 서명에 쓰는 kid
  status        text not null default 'issued',                       -- issued 받음 / active 등록됨 / revoked 폐기됨
  issued_at     timestamptz not null default date_trunc('milliseconds', now()),
  terms_version text not null,                                        -- 받을 때 동의한 한판 이용 조건의 판
  device_type   text,                                                 -- usb / pc
  device_hash   text,                                                 -- 기기 번호의 SHA-256(소문자 hex 64자). 폐기하면 지운다
  pc_consent_at timestamptz,                                          -- PC 보관 경고에 동의한 시각(앱이 보냄)
  activated_at  timestamptz,                                          -- 마지막 등록 시각
  revoked_at    timestamptz,
  revoked_by    text,                                                 -- member / admin
  last_seen_on  date,                                                 -- 마지막 상태 확인이 온 한국 날짜
  constraint hanpan_keys_kid_chk         check (length(kid) between 1 and 64),
  constraint hanpan_keys_terms_chk       check (length(terms_version) between 1 and 64),
  constraint hanpan_keys_status_chk      check (status in ('issued', 'active', 'revoked')),
  constraint hanpan_keys_device_type_chk check (device_type is null or device_type in ('usb', 'pc')),
  constraint hanpan_keys_device_hash_chk check (device_hash is null or device_hash ~ '^[0-9a-f]{64}$'),
  constraint hanpan_keys_revoked_by_chk  check (revoked_by is null or revoked_by in ('member', 'admin')),
  -- 상태별로 꼭 있어야 하는 값 / 없어야 하는 값
  constraint hanpan_keys_state_chk check (
       (status = 'issued'  and device_type is null and device_hash is null and activated_at is null
                           and revoked_at is null and revoked_by is null)
    or (status = 'active'  and device_type is not null and device_hash is not null and activated_at is not null
                           and revoked_at is null and revoked_by is null)
    or (status = 'revoked' and device_hash is null and revoked_at is not null and revoked_by is not null)
  )
);

create index if not exists hanpan_keys_member_idx on public.hanpan_keys (member_id);

-- ---------- 2) 권한 (RLS) ----------
alter table public.hanpan_keys enable row level security;

-- 쓰기 권한을 모두 거두고 읽기만 돌려준다 (읽을 수 있는 행은 아래 정책이 정한다)
revoke all on public.hanpan_keys from anon, authenticated;
grant select on public.hanpan_keys to anon, authenticated;

drop policy if exists "hanpan_keys own read" on public.hanpan_keys;
create policy "hanpan_keys own read" on public.hanpan_keys
  for select to authenticated
  using (member_id = (select auth.uid()) or is_admin());
-- 쓰기 정책은 일부러 두지 않는다. 쓰기는 아래 함수로만 한다.

-- ---------- 3) 한국 날짜 ----------
-- 마지막 사용일(last_seen_on)은 한국 날짜로 센다. UTC 15:00 에 날짜가 바뀐다.
create or replace function public.hanpan_key_kst_date(ts timestamptz) returns date
language sql immutable
set search_path = public
as $$
  select (ts at time zone 'Asia/Seoul')::date;
$$;

-- ---------- 4) 발급 ----------
-- 폐기하지 않은 키(issued + active)가 3개면 limit,
-- 24시간 안에 이미 10번 발급했으면 too-many, 아니면 새 행을 만들고 ok.
create or replace function public.hanpan_issue_key(
  p_member        uuid,
  p_kid           text,
  p_terms_version text
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r public.hanpan_keys;
begin
  -- 같은 회원의 발급 · 등록 · 폐기를 한 줄로 세운다
  perform pg_advisory_xact_lock(hashtextextended('hanpan_keys:' || p_member::text, 0));

  if (select count(*) from public.hanpan_keys
        where member_id = p_member and status <> 'revoked') >= 3 then
    return jsonb_build_object('outcome', 'limit');
  end if;

  if (select count(*) from public.hanpan_keys
        where member_id = p_member and issued_at > now() - interval '24 hours') >= 10 then
    return jsonb_build_object('outcome', 'too-many');
  end if;

  insert into public.hanpan_keys (member_id, kid, terms_version, issued_at)
  values (p_member, p_kid, p_terms_version, date_trunc('milliseconds', now()))
  returning * into r;

  return jsonb_build_object('outcome', 'ok', 'row', to_jsonb(r));
end;
$$;

-- ---------- 5) 기기 등록 ----------
-- 설계 6-4 등록 표 3~8번:
--   3 키가 없거나 회원이 다름 → not-found
--   4 폐기됨                  → revoked
--   5 이미 등록, 같은 기기     → ok (activated_at 을 지금으로, pc_consent_at 을 새 값으로)
--   6 이미 등록, 다른 기기     → used
--   7 그 회원의 등록된 키 3개  → limit
--   8 등록                    → ok
create or replace function public.hanpan_activate_key(
  p_key           uuid,
  p_member        uuid,
  p_device_type   text,
  p_device_hash   text,
  p_pc_consent_at timestamptz
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r public.hanpan_keys;
begin
  perform pg_advisory_xact_lock(hashtextextended('hanpan_keys:' || p_member::text, 0));

  select * into r from public.hanpan_keys where key_id = p_key for update;
  if not found or r.member_id is distinct from p_member then
    return jsonb_build_object('outcome', 'not-found');
  end if;

  if r.status = 'revoked' then
    return jsonb_build_object('outcome', 'revoked');
  end if;

  if r.status = 'active' then
    if r.device_type = p_device_type and r.device_hash = p_device_hash then
      update public.hanpan_keys
         set activated_at  = date_trunc('milliseconds', now()),
             pc_consent_at = p_pc_consent_at
       where key_id = p_key
      returning * into r;
      return jsonb_build_object('outcome', 'ok', 'row', to_jsonb(r));
    end if;
    return jsonb_build_object('outcome', 'used');
  end if;

  -- 아직 등록 전(issued)인 키
  if (select count(*) from public.hanpan_keys
        where member_id = p_member and status = 'active') >= 3 then
    return jsonb_build_object('outcome', 'limit');
  end if;

  update public.hanpan_keys
     set status        = 'active',
         device_type   = p_device_type,
         device_hash   = p_device_hash,
         pc_consent_at = p_pc_consent_at,
         activated_at  = date_trunc('milliseconds', now())
   where key_id = p_key
  returning * into r;

  return jsonb_build_object('outcome', 'ok', 'row', to_jsonb(r));
end;
$$;

-- ---------- 6) 상태 확인 ----------
-- 폐기되지 않은 키(issued · active)는 active, 폐기된 키는 revoked, 없으면 not-found.
-- 폐기되지 않은 키는 마지막 사용일을 오늘(한국)로 쓴다. 이미 오늘이면 쓰지 않는다.
-- 잠그지 않는다 (하루 한 번 쓰는 값이라 겹쳐도 같은 값이다).
create or replace function public.hanpan_key_status(p_key uuid) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r     public.hanpan_keys;
  today date := public.hanpan_key_kst_date(now());
begin
  select * into r from public.hanpan_keys where key_id = p_key;
  if not found then
    return jsonb_build_object('outcome', 'not-found');
  end if;

  if r.status = 'revoked' then
    return jsonb_build_object('outcome', 'revoked', 'kid', r.kid);
  end if;

  if r.last_seen_on is distinct from today then
    update public.hanpan_keys
       set last_seen_on = today
     where key_id = p_key
       and status <> 'revoked'               -- 읽은 뒤 그 사이에 폐기된 행은 건드리지 않는다
       and last_seen_on is distinct from today;
  end if;

  return jsonb_build_object('outcome', 'active', 'kid', r.kid);
end;
$$;

-- ---------- 7) 폐기 ----------
-- 본인 키가 아니거나 없으면 not-found. 이미 폐기된 키는 그대로 ok(같은 결과).
-- 폐기하면 기기 해시를 바로 지운다. 행(키 번호, 날짜, 기기 종류)은 이력으로 남긴다.
create or replace function public.hanpan_revoke_key(
  p_key    uuid,
  p_member uuid,
  p_by     text
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  r public.hanpan_keys;
begin
  perform pg_advisory_xact_lock(hashtextextended('hanpan_keys:' || p_member::text, 0));

  select * into r from public.hanpan_keys
   where key_id = p_key and member_id = p_member
   for update;
  if not found then
    return jsonb_build_object('outcome', 'not-found');
  end if;

  if r.status <> 'revoked' then
    update public.hanpan_keys
       set status      = 'revoked',
           device_hash = null,
           revoked_at  = date_trunc('milliseconds', now()),
           revoked_by  = p_by
     where key_id = p_key
    returning * into r;
  end if;

  return jsonb_build_object('outcome', 'ok', 'row', to_jsonb(r));
end;
$$;

-- ---------- 8) 함수 실행 권한: service_role 만 ----------
revoke all on function public.hanpan_issue_key(uuid, text, text)                          from public, anon, authenticated;
revoke all on function public.hanpan_activate_key(uuid, uuid, text, text, timestamptz)   from public, anon, authenticated;
revoke all on function public.hanpan_key_status(uuid)                                    from public, anon, authenticated;
revoke all on function public.hanpan_revoke_key(uuid, uuid, text)                        from public, anon, authenticated;

grant execute on function public.hanpan_issue_key(uuid, text, text)                        to service_role;
grant execute on function public.hanpan_activate_key(uuid, uuid, text, text, timestamptz) to service_role;
grant execute on function public.hanpan_key_status(uuid)                                  to service_role;
grant execute on function public.hanpan_revoke_key(uuid, uuid, text)                      to service_role;

commit;

-- ---------- 9) 확인 ----------
-- 아래 결과에 여섯 줄(표 1 · 함수 5)이 보이고, 네 함수의 anon_can / member_can 이 모두 false 면 끝.
select 'table' as kind, 'hanpan_keys' as name, null::boolean as anon_can, null::boolean as member_can
 where to_regclass('public.hanpan_keys') is not null
union all
select 'function', p.proname,
       has_function_privilege('anon', p.oid, 'execute'),
       has_function_privilege('authenticated', p.oid, 'execute')
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('hanpan_key_kst_date', 'hanpan_issue_key', 'hanpan_activate_key',
                     'hanpan_key_status', 'hanpan_revoke_key');
