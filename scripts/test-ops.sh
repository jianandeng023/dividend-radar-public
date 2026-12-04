#!/usr/bin/env bash
# Deterministic failure injection; all Docker/network calls are fake and no user data is read.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
mkdir -p "$temp/repo/scripts" "$temp/bin" "$temp/state"
cp "$root/scripts/"{ops-common,recover-dev,ops-maintenance,backup,backup-offsite,restore-drill}.sh "$temp/repo/scripts/"
export RADAR_STATE_DIR="$temp/state" EVENTS="$temp/events" CASE=healthy PATH="$temp/bin:$PATH"
: > "$EVENTS"
cat > "$temp/bin/docker" <<'PY'
#!/usr/bin/env python3
import sys,os,json
args=sys.argv[1:]; case=os.environ['CASE']
if args[0]=='info': print('fake');sys.exit(0)
if args[0]=='inspect':
    if args[1]=='api': print('healthy');sys.exit(0)
    ports=[{'HostIp':'127.0.0.1','HostPort':'3000'},{'HostIp':'192.0.2.10','HostPort':'3000'}]
    state={'Running':case not in ['failed','stopped'],'ExitCode':0 if case=='stopped' else 255,'Error':'bind failed' if case=='failed' else '', 'StartedAt':'2020-01-01T00:00:00Z'}
    print(json.dumps({'State':state,'Config':{'Labels':{'com.docker.compose.project':'dividend-radar','com.docker.compose.service':'web'}},'HostConfig':{'PortBindings':{'3000/tcp':ports}},'NetworkSettings':{'Ports':{} if case=='missing_ports' else {'3000/tcp':ports}}}));sys.exit(0)
assert args[:3]==['compose','-p','dividend-radar'],args
args=args[3:]
if args[0]=='config': print(json.dumps({'name':'dividend-radar','services':{'web':{'ports':[{'host_ip':'127.0.0.1','target':3000,'published':'3030' if case=='wrong_port' else '3000'},{'host_ip':'192.0.2.10','target':3000,'published':'3000'}]}}}));sys.exit(0)
if args[0]=='ps': print(args[-1]);sys.exit(0)
if args[0]=='up':
    assert args==['up','-d','--no-deps','--no-build','--force-recreate','web'],args
    with open(os.environ['EVENTS'],'a') as f:f.write('recover\n')
    sys.exit(0)
if args[0]=='exec':
    if 'pg_restore' in args: assert sys.stdin.read()=='FAKE_ARCHIVE\n';sys.exit(0)
    if case=='backup_fail':print('PARTIAL');sys.exit(1)
    print('FAKE_ARCHIVE');sys.exit(0)
raise RuntimeError(args)
PY
cat > "$temp/bin/ip" <<'PY'
#!/usr/bin/env python3
import json,os
ips=['127.0.0.1'] if os.environ['CASE']=='waiting' else ['127.0.0.1','192.0.2.10']
print(json.dumps([{'addr_info':[{'local':v} for v in ips]}]))
PY
cat > "$temp/bin/curl" <<'SH2'
#!/bin/sh
exit 0
SH2
chmod +x "$temp/bin/"*
status() { python3 -c 'import json,sys; assert json.load(open(sys.argv[1]))["status"]==sys.argv[2]' "$RADAR_STATE_DIR/$1.json" "$2"; }
run() { bash "$temp/repo/scripts/recover-dev.sh" >/dev/null; }
run; status recovery healthy
CASE=waiting run; status recovery waiting; test ! -s "$EVENTS"
bash "$temp/repo/scripts/ops-maintenance.sh" pause >/dev/null
CASE=failed run; status recovery paused; test ! -s "$EVENTS"
bash "$temp/repo/scripts/ops-maintenance.sh" resume >/dev/null
CASE=failed run; status recovery suspect; test ! -s "$EVENTS"
CASE=failed run; status recovery recovering; test "$(wc -l < "$EVENTS")" -eq 1
CASE=failed run; CASE=failed run; status recovery cooldown; test "$(wc -l < "$EVENTS")" -eq 1
rm -f "$RADAR_STATE_DIR/last-recovery" "$RADAR_STATE_DIR/recovery-failures"
CASE=missing_ports run; CASE=missing_ports run; status recovery recovering; test "$(wc -l < "$EVENTS")" -eq 2
CASE=stopped run; status recovery stopped; test "$(wc -l < "$EVENTS")" -eq 2
if CASE=wrong_port run 2>/dev/null; then echo 'wrong port accepted' >&2;exit 1;fi
if CASE=backup_fail bash "$temp/repo/scripts/backup.sh" >/dev/null; then echo 'failed backup accepted' >&2;exit 1;fi
status backup failed
test -z "$(find "$temp/repo/backups" -maxdepth 1 -name '*.dump' -print)"
bash "$temp/repo/scripts/backup.sh" >/dev/null
status backup backed_up
file="$(find "$temp/repo/backups" -maxdepth 1 -name '*.dump' -print)"
test -s "$file.sha256"
printf 'corrupted' >> "$file"
if bash "$temp/repo/scripts/restore-drill.sh" "$file" >/dev/null 2>&1; then echo 'corrupted backup accepted' >&2;exit 1;fi
status restore failed
printf 'PASS ops: maintenance, missing address, failed container, missing ports, cooldown, manual stop, scope guard, atomic backup, checksum corruption\n'
