#!/usr/bin/env bash
# Called once per minute by a user timer; healthy services are never restarted.
source "$(dirname "$0")/ops-common.sh"
exec 9>"$RADAR_STATE_DIR/recovery.lock"
flock -n 9 || exit 0
if [[ -e "$RADAR_STATE_DIR/maintenance" ]]; then
  radar_status recovery paused '维护模式：自动恢复已暂停'; exit 0
fi
if ! timeout 10 docker info --format '{{.ServerVersion}}' >/dev/null 2>&1; then
  radar_status recovery waiting '等待 Docker 启动'; exit 0
fi
addresses="$(radar_validate_dev)"
ready="$(ip -j address show | python3 -c 'import json,sys; print("\n".join(a["local"] for i in json.load(sys.stdin) for a in i.get("addr_info",[])))')"
while IFS= read -r address; do
  if ! grep -Fxq "$address" <<< "$ready"; then
    radar_status recovery waiting "等待绑定地址 $address 就绪"; exit 0
  fi
done <<< "$addresses"
id="$(radar_compose ps -a -q web)"
if [[ -z "$id" ]]; then
  radar_status recovery stopped '未发现现有测试网页容器；尊重主动删除，需人工部署'; exit 0
fi
state="$(docker inspect "$id" --format '{{json .}}' | python3 -c '
import json,sys,time,datetime
c=json.load(sys.stdin); s=c["State"]; labels=c["Config"]["Labels"]
if labels.get("com.docker.compose.project")!="dividend-radar" or labels.get("com.docker.compose.service")!="web":sys.exit("wrong container")
if s["Running"]:
    started=datetime.datetime.fromisoformat(s["StartedAt"].replace("Z","+00:00"))
    if time.time()-started.timestamp()<120: print("starting")
    else:
        expected=c["HostConfig"].get("PortBindings",{}).get("3000/tcp",[])
        actual=c["NetworkSettings"].get("Ports",{}).get("3000/tcp") or []
        print("running" if all(p in actual for p in expected) and expected else "missing_ports")
elif s.get("ExitCode")==0 and not s.get("Error"): print("stopped")
else: print("failed")')"
if [[ "$state" == starting || "$state" == stopped ]]; then
  radar_status recovery "$state" '启动宽限期或主动正常停止；不自动重建'; exit 0
fi
if [[ "$state" == running ]]; then
  healthy=1
  while IFS= read -r address; do
    if ! curl --noproxy '*' --silent --fail --max-time 5 "http://$address:3000/api/health" >/dev/null || ! curl --noproxy '*' --silent --fail --max-time 5 "http://$address:3000/" >/dev/null; then healthy=0; fi
  done <<< "$addresses"
  if [[ "$healthy" -eq 1 ]]; then
    rm -f "$RADAR_STATE_DIR/recovery-failures"
    radar_status recovery healthy '测试网页和所有配置入口均可访问'; exit 0
  fi
fi
failures="$(cat "$RADAR_STATE_DIR/recovery-failures" 2>/dev/null || echo 0)"
[[ "$failures" =~ ^[0-9]+$ ]] || failures=0
failures=$((failures+1)); printf '%s' "$failures" > "$RADAR_STATE_DIR/recovery-failures"
if [[ "$failures" -lt 2 ]]; then radar_status recovery suspect '首次发现异常，下一轮复查'; exit 0; fi
last="$(cat "$RADAR_STATE_DIR/last-recovery" 2>/dev/null || echo 0)"
now="$(date +%s)"
if [[ "$last" =~ ^[0-9]+$ ]] && ((now-last<600)); then radar_status recovery cooldown '恢复冷却中，避免频繁重启'; exit 0; fi
api="$(radar_compose ps -a -q api)"
if [[ -z "$api" ]] || [[ "$(docker inspect "$api" --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}')" != healthy ]]; then
  radar_status recovery degraded '后端尚未健康，暂不重建网页；请检查后端'; exit 0
fi
printf '%s' "$now" > "$RADAR_STATE_DIR/last-recovery"
if timeout 90 docker compose -p dividend-radar up -d --no-deps --no-build --force-recreate web >"$RADAR_STATE_DIR/recovery-last.log" 2>&1; then
  rm -f "$RADAR_STATE_DIR/recovery-failures"
  radar_status recovery recovering '已恢复测试网页容器；下一轮检查入口'
else
  radar_status recovery failed '网页恢复失败，详情见 recovery-last.log'; exit 1
fi
