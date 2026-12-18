-- 源光空间 (Source Light Space) Supabase Schema
-- 保留现有账号结构、T0 切刀隔离、人民币余额 (fen)、原子序列码核销、HTML/Godot 双引擎分发

create extension if not exists "pgcrypto";

-- 1. 平台全局配置（含 T0 切刀时刻）
create table if not exists public.platform_settings (
  id text primary key default 'default',
  t0_cutoff timestamptz not null default now(),
  legacy_sync_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.platform_settings (id, legacy_sync_enabled)
values ('default', false)
on conflict (id) do nothing;

-- 2. 源光 ID 扩展资料（兼容既有账号结构，不破坏 auth.users）
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  avatar_url text not null default '',
  legacy_account_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. 人民币钱包余额（单位：分，禁止前端直接改写）
create table if not exists public.wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance_fen bigint not null default 0 check (balance_fen >= 0),
  updated_at timestamptz not null default now()
);

-- 4. 序列码表（人工微信充值 / 造梦空间站每日商店兑换）
create table if not exists public.redemption_codes (
  code text primary key,
  amount_fen bigint not null check (amount_fen > 0),
  source_type text not null check (source_type in ('manual_wechat', 'daily_shop', 'promo')),
  status text not null default 'unused' check (status in ('unused', 'redeemed', 'revoked', 'expired')),
  remark text not null default '',
  created_by uuid references auth.users(id),
  redeemed_by uuid references auth.users(id),
  redeemed_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- 5. 资金流水表
create table if not exists public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  delta_fen bigint not null,
  balance_after_fen bigint not null,
  tx_type text not null check (tx_type in ('redeem', 'purchase', 'refund', 'adjust')),
  ref_id text not null default '',
  description text not null default '',
  created_at timestamptz not null default now()
);

-- 6. 作品表（仅 HTML / Godot 双引擎，T0 之后独立发布）
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  publisher_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  description text not null default '',
  engine text not null check (engine in ('html', 'godot')),
  orientation text not null default 'landscape' check (orientation in ('landscape', 'portrait')),
  price_fen bigint not null default 0 check (price_fen >= 0),
  source_platform text not null default 'yuanguang_space' check (source_platform in ('yuanguang_space', 'dream_space_archive')),
  artifact_path text not null,
  artifact_name text not null,
  entry_url text not null default '',
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 7. 我的库（已购买 / 已入库）
create table if not exists public.library_items (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  paid_fen bigint not null default 0,
  created_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

-- 8. 我的收藏
create table if not exists public.favorites (
  user_id uuid not null references auth.users(id) on delete cascade,
  game_id uuid not null references public.games(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

-- 9. 文章表（仅纯图文公告/日志，无视频）
create table if not exists public.articles (
  id uuid primary key default gen_random_uuid(),
  author_id uuid references auth.users(id) on delete set null,
  title text not null,
  body text not null,
  published_at timestamptz not null default now()
);

-- 10. 服务端管理员表（用于发放序列码 / 调整 T0）
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 自动初始化 profile 与 wallet
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email, '@', 1), ''))
  on conflict (id) do nothing;

  insert into public.wallets (user_id, balance_fen)
  values (new.id, 0)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 原子兑换序列码 RPC
create or replace function public.redeem_code_atomic(p_code text, p_user_id uuid)
returns jsonb
language plpgsql
security definer
