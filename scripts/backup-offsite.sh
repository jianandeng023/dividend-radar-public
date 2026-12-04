#!/usr/bin/env bash
# Optional. Requires an explicitly configured SSH target and a GPG public recipient.
# No password/private key is accepted in command arguments or logs.
source "$(dirname "$0")/ops-common.sh"
file="${1:?请提供已校验的备份文件}"
: "${RADAR_BACKUP_REMOTE:?请配置已信任的 SSH host 别名}"
: "${RADAR_BACKUP_REMOTE_DIR:?请配置远程目录}"
: "${RADAR_BACKUP_RECIPIENT:?请配置已导入的 GPG 公钥指纹}"
[[ "$RADAR_BACKUP_REMOTE" =~ ^[a-zA-Z0-9][a-zA-Z0-9@._-]*$ && "$RADAR_BACKUP_REMOTE_DIR" =~ ^/[a-zA-Z0-9_./-]+$ ]] || { echo '异机目标格式无效' >&2; exit 1; }
[[ "$RADAR_BACKUP_RECIPIENT" =~ ^[a-fA-F0-9]{40,64}$ ]] || { echo '请使用完整 GPG 公钥指纹' >&2; exit 1; }
temporary="$(mktemp -d)"
trap 'rm -rf "$temporary"' EXIT
name="$(basename "$file").gpg"
gpg --batch --yes --trust-model always --recipient "$RADAR_BACKUP_RECIPIENT" --output "$temporary/$name" --encrypt "$file"
# BatchMode + strict host keys: a timer must not hang or silently trust a new server.
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$RADAR_BACKUP_REMOTE" "umask 077; mkdir -p '$RADAR_BACKUP_REMOTE_DIR'"
scp -q -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$temporary/$name" "$RADAR_BACKUP_REMOTE:$RADAR_BACKUP_REMOTE_DIR/.$name.part"
ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$RADAR_BACKUP_REMOTE" "mv '$RADAR_BACKUP_REMOTE_DIR/.$name.part' '$RADAR_BACKUP_REMOTE_DIR/$name'"
