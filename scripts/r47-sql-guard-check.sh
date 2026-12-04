#!/bin/bash
# Round 47 review D1-P2-6: runs migration 0005 then 0047 (twice) on a throwaway Postgres 16 and checks the reply guards for real:
# the 5-reply cap across member and invite replies, the open check, and both race orders (one session holds the request row lock).
# Needs the PostgreSQL 16 server binaries (/usr/lib/postgresql/16/bin) and a "postgres" OS user. Touches nothing but a temp folder.
# Usage: bash scripts/r47-sql-guard-check.sh   (prints PASS or FAIL, exit 0 on PASS)
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
B=/usr/lib/postgresql/16/bin
D=$(mktemp -d /tmp/r47-sqlguard-XXXX); chown postgres "$D"
PORT=$((54000 + RANDOM % 900))
su postgres -c "$B/initdb -D $D/data -A trust >/dev/null && $B/pg_ctl -D $D/data -o '-p $PORT -k $D' -l $D/log start >/dev/null" || { echo "FAIL: could not start postgres"; exit 1; }
trap 'su postgres -c "$B/pg_ctl -D $D/data stop -m fast" >/dev/null 2>&1; rm -rf "$D"' EXIT
sleep 1
P="psql -h $D -p $PORT -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA"
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected [$3] got [$2]"; fail=1; fi; }
$P <<'EOF'
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key);
create table public.holler_signals (id bigserial primary key, source text, summary text);
create table public.holler_matches (id bigserial primary key);
create table public.holler_profiles (user_id uuid primary key);
EOF
$P -1 -f "$REPO/supabase/migrations/0005_holler_requests.sql" >/dev/null 2>&1 || { echo "FAIL: 0005"; exit 1; }
for i in 1 2; do $P -1 -f "$REPO/supabase/migrations/0047_holler_requests_v2.sql" >/dev/null 2>&1 || { echo "FAIL: 0047 run $i"; exit 1; }; done
echo "ok   0047 applied twice"
$P <<'EOF'
insert into auth.users select ('00000000-0000-0000-0000-00000000000'||g)::uuid from generate_series(1,9) g;
insert into holler_requests (id, public_id, status, trade, zip, confirm_token_hash, close_token_hash, remove_token_hash, consent_at, expires_at, email)
values ('10000000-0000-0000-0000-000000000001','req_a','open','roofing','30301','c1','x1','r1',now(), now()+interval '5 days','a@b.c'),
       ('10000000-0000-0000-0000-000000000002','req_b','open','roofing','30301','c2','x2','r2',now(), now()+interval '5 days','a@b.c'),
       ('10000000-0000-0000-0000-000000000003','req_c','closed','roofing','30301','c3','x3','r3',now(), now()+interval '5 days',null);
insert into holler_request_invites (request_id, email_hash, business_name, reply_token_hash, optout_token_hash)
select r, lpad(to_hex(g),64,'0'), 'Biz', 'rt'||r||g, 'ot'||r||g
from unnest(array['10000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000003']::uuid[]) r, generate_series(1,3) g;
EOF
A=10000000-0000-0000-0000-000000000001
inv() { $P -c "update holler_request_invites set replied_at = now() where request_id = '$1' and id = (select id from holler_request_invites where request_id = '$1' and replied_at is null order by id limit 1)" 2>&1 | grep -o 'holler_request_[a-z_]*' | head -1; }
mem() { $P -c "insert into holler_request_replies (request_id, user_id) values ('$1','00000000-0000-0000-0000-00000000000$2')" 2>&1 | grep -o 'holler_request_[a-z_]*' | head -1; }
check "member 1-3 accepted" "$(mem $A 1)$(mem $A 2)$(mem $A 3)" ""
check "invite reply 4 accepted" "$(inv $A)" ""
check "invite reply 5 accepted" "$(inv $A)" ""
check "member reply 6 refused" "$(mem $A 4)" "holler_request_reply_cap"
check "invite reply 6 refused" "$(inv $A)" "holler_request_reply_cap"
check "invite reply on a closed request refused" "$(inv 10000000-0000-0000-0000-000000000003)" "holler_request_not_open"
check "release (replied_at back to null) passes" "$($P -c "update holler_request_invites set replied_at = null where request_id = '$A' and replied_at is not null and id = (select max(id) from holler_request_invites where request_id='$A' and replied_at is not null)" 2>&1 | grep -o 'holler_request_[a-z_]*')" ""
# Race on request B: 4 member replies, then one session holds the row lock while inserting the 5th; an invite reply waits and is refused.
Bq=10000000-0000-0000-0000-000000000002
mem $Bq 1 >/dev/null; mem $Bq 2 >/dev/null; mem $Bq 3 >/dev/null; mem $Bq 4 >/dev/null
( $P -c "begin; insert into holler_request_replies (request_id, user_id) values ('$Bq','00000000-0000-0000-0000-000000000005'); select pg_sleep(2); commit;" >/dev/null 2>&1 & )
sleep 0.5
check "race: invite reply waits for the member reply's lock, then is refused" "$(inv $Bq)" "holler_request_reply_cap"
check "race: total replies on B stay at 5" "$($P -c "select (select count(*) from holler_request_replies where request_id='$Bq') + (select count(*) from holler_request_invites where request_id='$Bq' and replied_at is not null)")" "5"
check "grants: no anon or authenticated on the new tables" "$($P -c "select count(*) from information_schema.role_table_grants where table_name in ('holler_request_invites','holler_request_optouts') and grantee in ('anon','authenticated')")" "0"
if [ $fail = 0 ]; then echo PASS; else echo FAIL; exit 1; fi
