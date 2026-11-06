-- =====================================================================
-- TEN AI — 광고성 정보(트렌드 메일) 수신 동의: 상태 표 · 이력 표 · 권한(RLS) · 함수 · 가입 트리거
-- ---------------------------------------------------------------------
-- 실행 위치 (바로 열기):
--   https://supabase.com/dashboard/project/pjulgdlbgaobyvnfjzhe/sql/new
--   대시보드 > SQL Editor > New query > 아래 전체 붙여넣기 > Run
--
--   먼저 들어가 있어야 하는 것: 없음 (auth.users 만 쓴다)
--   설계: docs/superpowers/specs/2026-11-06-hanpan-keyserver-design.md 10장
--
-- 실행 후 확인:
--   맨 끝 확인 쿼리에 여섯 줄(표 2 · 함수 2 · 트리거 2)이 보이고,
--   set_marketing_consent 는 anon_can = false · member_can = true,
--   handle_new_user_marketing 은 둘 다 false 면 끝.
--
-- ---------------------------------------------------------------------
-- 이 스크립트가 데이터에 미치는 영향
--
--   구분                                     | 영향
--   ---------------------------------------- | -----------------------------------
--   marketing_consents 테이블                | 새로 생성 (없을 때만)
--   marketing_consent_log 테이블             | 새로 생성 (없을 때만)
--   marketing_consent_log_member_idx 색인    | 새로 생성 (없을 때만)
--   "marketing_consents own read" 정책       | 지우고 다시 만듦 (같은 내용)
--   "marketing_consent_log own read" 정책    | 지우고 다시 만듦 (같은 내용)
--   marketing_consent_log_no_update() 함수   | 새로 생성 / 같은 이름이면 교체
--   marketing_consent_log_no_update 트리거   | 지우고 다시 만듦 (같은 내용)
--   set_marketing_consent() 함수             | 새로 생성 / 같은 이름이면 교체
--   handle_new_user_marketing() 함수         | 새로 생성 / 같은 이름이면 교체
--   on_auth_user_created_marketing 트리거    | auth.users 에 지우고 다시 만듦 (같은 내용)
--   on_auth_user_updated_marketing 트리거    | auth.users 에 지우고 다시 만듦 (같은 내용)
--   기존 handle_new_user · on_auth_user_created | 건드리지 않음 (트리거를 따로 단다)
--   auth.users 의 회원 삭제                  | 그 회원의 두 표 행도 함께 지워짐 (on delete cascade)
--   기존 테이블 · 함수 전부                  | 건드리지 않음
--
--   여러 번 실행해도 안전합니다 (if not exists / create or replace / drop ... if exists).
--   이미 쌓인 동의 상태와 이력은 지우거나 고치지 않습니다.
--
-- ---------------------------------------------------------------------
-- 보안 구조
--
--   두 표 모두 RLS 를 켜고 읽기 정책 하나만 둔다: 로그인 회원은 본인 행만 읽는다.
--   익명(anon)은 아무 행도 못 본다. anon · authenticated 의 쓰기 권한은 모두 거둔다.
--   → 쓰기는 아래 두 함수로만 한다.
--
--   set_marketing_consent(p_promo_use, p_email_ads, p_text_version)
--     부른 사람(auth.uid()) 본인 것만 바꾼다. 다른 회원 번호를 받는 인자가 없다.
--     security definer · search_path = public. 실행 권한은 authenticated 에게만 준다
--     (public · anon 에서는 거둔다). 상태를 고치고 이력을 한 줄 더한 뒤
--     처리 시각 { processedAt } 을 돌려준다 — 화면의 결과 팝업에 쓴다.
--
--   handle_new_user_marketing()  (트리거 on_auth_user_created_marketing · on_auth_user_updated_marketing)
--     가입 때 넘긴 메타데이터 marketing_promo_use · marketing_email_ads ·
--     marketing_text_version 을 읽는다. 둘 중 하나라도 참일 때만 source = 'signup' 으로
--     상태와 이력을 만든다. 둘 다 거짓이거나 값이 없거나 이상하면 아무것도 쓰지 않는다
--     (체크하지 않은 가입은 의사 표시가 없으므로 회원 페이지 카드로 다시 묻는다, 설계 10-1).
--     어떤 값이 와도 오류를 내지 않는다 — 동의는 선택이고 가입을 막으면 안 된다.
--     판이 'YYYY-MM-DD' 모양이 아니면 'unknown' 으로 적는다(set_marketing_consent 는 오류).
--     메일 확인 전에 메타데이터의 동의 값이 바뀌면(같은 주소로 다시 가입) 그 값으로 다시 기록한다.
--
--   이력(marketing_consent_log)은 지우거나 고치지 않는다(설계 10-2: 동의 입증 책임).
--   update 는 트리거로 막는다(관리자 권한 포함). delete 는 탈퇴 때의 cascade 때문에
--   트리거로 막지 않고 권한만 거둔다.
--
--   *_at 열은 각 동의를 마지막으로 "켠" 시각이다. 끄면 값은 그대로 남는다.
--   2년마다 하는 수신 동의 확인은 email_ads_at 을 기준으로 한다(설계 10-3).
--   시각은 밀리초로 잘라 쓴다(JS Date 와 정밀도를 맞춘다).
-- =====================================================================

-- 한 트랜잭션으로 묶는다: 함수를 만든 뒤 실행 권한을 거두기 전, 정책을 지운 뒤 다시 만들기 전의
-- 틈이 밖에서 보이지 않게 하려는 것이다. 중간에 오류가 나면 아무것도 바뀌지 않는다.
begin;

-- ---------- 1) 지금 상태 ----------
create table if not exists public.marketing_consents (
  member_id    uuid primary key references auth.users(id) on delete cascade,
  promo_use    boolean not null default false,       -- 홍보·광고 목적의 개인정보 이용 동의
  promo_use_at timestamptz,                          -- promo_use 를 마지막으로 켠 시각
  email_ads    boolean not null default false,       -- 광고성 정보 수신 동의 (이메일)
  email_ads_at timestamptz,                          -- email_ads 를 마지막으로 켠 시각 (2년 확인 기준)
  updated_at   timestamptz not null default date_trunc('milliseconds', now()),
  text_version text not null,                        -- 화면에 보인 동의 글의 판 (예: 2026-11-20)
  source       text not null,                        -- signup / member-page / unsubscribe / admin
  constraint marketing_consents_text_chk   check (length(text_version) between 1 and 64),
  constraint marketing_consents_source_chk check (source in ('signup', 'member-page', 'unsubscribe', 'admin'))
);

-- ---------- 2) 바꾼 이력 ----------
create table if not exists public.marketing_consent_log (
  id           bigint generated always as identity primary key,
  member_id    uuid not null references auth.users(id) on delete cascade,
  promo_use    boolean not null,
  email_ads    boolean not null,
  text_version text not null,
  source       text not null,
  created_at   timestamptz not null default date_trunc('milliseconds', now()),
  constraint marketing_consent_log_text_chk   check (length(text_version) between 1 and 64),
  constraint marketing_consent_log_source_chk check (source in ('signup', 'member-page', 'unsubscribe', 'admin'))
);

create index if not exists marketing_consent_log_member_idx on public.marketing_consent_log (member_id, created_at);

-- ---------- 3) 권한 (RLS) ----------
alter table public.marketing_consents    enable row level security;
alter table public.marketing_consent_log enable row level security;

-- 쓰기 권한을 모두 거두고 읽기만 돌려준다 (읽을 수 있는 행은 아래 정책이 정한다)
revoke all on public.marketing_consents    from anon, authenticated;
revoke all on public.marketing_consent_log from anon, authenticated;
grant select on public.marketing_consents    to authenticated;
grant select on public.marketing_consent_log to authenticated;

drop policy if exists "marketing_consents own read" on public.marketing_consents;
create policy "marketing_consents own read" on public.marketing_consents
  for select to authenticated
  using (member_id = (select auth.uid()));

drop policy if exists "marketing_consent_log own read" on public.marketing_consent_log;
create policy "marketing_consent_log own read" on public.marketing_consent_log
  for select to authenticated
  using (member_id = (select auth.uid()));
-- 쓰기 정책은 일부러 두지 않는다. 쓰기는 아래 함수로만 한다.

-- ---------- 4) 이력은 고치지 않는다 ----------
create or replace function public.marketing_consent_log_no_update() returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'marketing_consent_log 는 고칠 수 없습니다' using errcode = '42501';
end;
$$;

drop trigger if exists marketing_consent_log_no_update on public.marketing_consent_log;
create trigger marketing_consent_log_no_update
  before update on public.marketing_consent_log
  for each row execute function public.marketing_consent_log_no_update();

-- ---------- 5) 회원 페이지에서 바꾸기 ----------
-- 상태를 고치고(없으면 만들고) 이력을 한 줄 더한다. 둘 다 거짓이어도 "받지 않음"으로 기록한다.
create or replace function public.set_marketing_consent(
  p_promo_use    boolean,
  p_email_ads    boolean,
  p_text_version text
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  ts  timestamptz := date_trunc('milliseconds', now());
begin
  if uid is null then
    raise exception '로그인한 회원만 바꿀 수 있습니다' using errcode = '42501';
  end if;
  if p_promo_use is null or p_email_ads is null then
    raise exception '동의 값이 비었습니다' using errcode = '22004';
  end if;
  -- 판은 화면 상수 MARKETING_TEXT_VERSION 과 같은 'YYYY-MM-DD' 모양만 받는다(동의 입증용 값)
  if p_text_version is null or p_text_version !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception '동의 글의 판이 올바르지 않습니다' using errcode = '22023';
  end if;

  insert into public.marketing_consents as c
         (member_id, promo_use, promo_use_at, email_ads, email_ads_at, updated_at, text_version, source)
  values (uid,
          p_promo_use, case when p_promo_use then ts end,
          p_email_ads, case when p_email_ads then ts end,
          ts, p_text_version, 'member-page')
  on conflict (member_id) do update
     set promo_use    = excluded.promo_use,
         -- 꺼져 있다가 켤 때만 새 시각. 계속 켜 두거나 끄면 마지막으로 켠 시각을 그대로 둔다
         promo_use_at = case when excluded.promo_use and not c.promo_use then ts else c.promo_use_at end,
         email_ads    = excluded.email_ads,
         email_ads_at = case when excluded.email_ads and not c.email_ads then ts else c.email_ads_at end,
         updated_at   = ts,
         text_version = excluded.text_version,
         source       = excluded.source;

  insert into public.marketing_consent_log (member_id, promo_use, email_ads, text_version, source, created_at)
  values (uid, p_promo_use, p_email_ads, p_text_version, 'member-page', ts);

  return jsonb_build_object('processedAt', ts);
end;
$$;

-- ---------- 6) 가입 때 함께 고른 동의 ----------
-- insert(가입) 와 update(메일 확인 전 메타데이터가 바뀜) 두 트리거가 같은 함수를 쓴다.
--   update 쪽은 방어용이다. 2026-11-06 로컬 GoTrue 에서는 메일 확인 전 같은 주소로 다시 가입해도
--   메타데이터를 저장하지 않았다(그래서 화면은 응답 메타데이터로 기록 여부를 확인한다).
--   GoTrue 판에 따라 다시 가입할 때 메타데이터를 고친다면, 그 값을 'signup' 으로 기록해
--   화면이 띄우는 결과 팝업과 기록이 어긋나지 않게 한다.
--   메일 확인을 마친 회원의 메타데이터 변경은 무시한다 — 그 뒤의 변경은 set_marketing_consent 로만 한다.
create or replace function public.handle_new_user_marketing() returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  meta  jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  promo boolean := coalesce((meta -> 'marketing_promo_use') = 'true'::jsonb, false);  -- JSON 참(true)만 참으로 본다
  email boolean := coalesce((meta -> 'marketing_email_ads') = 'true'::jsonb, false);
  ver   text := meta ->> 'marketing_text_version';
  ts    timestamptz := date_trunc('milliseconds', now());
  old_meta jsonb;
begin
  if tg_op = 'UPDATE' then
    if new.email_confirmed_at is not null then
      return new;
    end if;
    old_meta := coalesce(old.raw_user_meta_data, '{}'::jsonb);
    -- 동의 값이 그대로면 할 일이 없다
    if (old_meta -> 'marketing_promo_use')    is not distinct from (meta -> 'marketing_promo_use')
       and (old_meta -> 'marketing_email_ads')    is not distinct from (meta -> 'marketing_email_ads')
       and (old_meta -> 'marketing_text_version') is not distinct from (meta -> 'marketing_text_version') then
      return new;
    end if;
  end if;

  -- 체크하지 않은 가입은 의사 표시가 없다 — 아무것도 쓰지 않는다
  if not (promo or email) then
    return new;
  end if;
  -- 판이 'YYYY-MM-DD' 모양이 아니면 'unknown' 으로 적는다(가입은 막지 않는다)
  if ver is null or ver !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    ver := 'unknown';
  end if;

  insert into public.marketing_consents as c
         (member_id, promo_use, promo_use_at, email_ads, email_ads_at, updated_at, text_version, source)
  values (new.id, promo, case when promo then ts end, email, case when email then ts end, ts, ver, 'signup')
  on conflict (member_id) do update
     set promo_use    = excluded.promo_use,
         promo_use_at = case when excluded.promo_use and not c.promo_use then ts else c.promo_use_at end,
         email_ads    = excluded.email_ads,
         email_ads_at = case when excluded.email_ads and not c.email_ads then ts else c.email_ads_at end,
         updated_at   = ts,
         text_version = excluded.text_version,
         source       = excluded.source;

  insert into public.marketing_consent_log (member_id, promo_use, email_ads, text_version, source, created_at)
  values (new.id, promo, email, ver, 'signup', ts);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_marketing on auth.users;
create trigger on_auth_user_created_marketing
  after insert on auth.users
  for each row execute function public.handle_new_user_marketing();

drop trigger if exists on_auth_user_updated_marketing on auth.users;
create trigger on_auth_user_updated_marketing
  after update of raw_user_meta_data on auth.users
  for each row execute function public.handle_new_user_marketing();

-- ---------- 7) 함수 실행 권한 ----------
revoke all on function public.set_marketing_consent(boolean, boolean, text) from public, anon;
grant execute on function public.set_marketing_consent(boolean, boolean, text) to authenticated;

-- 트리거 함수는 아무도 직접 부를 일이 없다
revoke all on function public.handle_new_user_marketing()        from public, anon, authenticated;
revoke all on function public.marketing_consent_log_no_update()  from public, anon, authenticated;

commit;

-- ---------- 8) 확인 ----------
-- 여섯 줄(표 2 · 함수 2 · 트리거 2)이 보이고, set_marketing_consent 는 anon_can = false · member_can = true,
-- handle_new_user_marketing 은 둘 다 false 면 끝.
select 'table' as kind, t.name, null::boolean as anon_can, null::boolean as member_can
  from (values ('marketing_consents'), ('marketing_consent_log')) as t(name)
 where to_regclass('public.' || t.name) is not null
union all
select 'function', p.proname,
       has_function_privilege('anon', p.oid, 'execute'),
       has_function_privilege('authenticated', p.oid, 'execute')
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public'
   and p.proname in ('set_marketing_consent', 'handle_new_user_marketing')
union all
select 'trigger', tgname, null, null
  from pg_trigger
 where tgrelid = 'auth.users'::regclass
   and tgname in ('on_auth_user_created_marketing', 'on_auth_user_updated_marketing');
