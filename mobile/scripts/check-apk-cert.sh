#!/bin/sh
# Verify every signer reported by apksigner against the pinned Nyra release identity.
set -eu
if [ "$#" -ne 2 ]; then
  echo "用法：check-apk-cert.sh <apksigner-output-file> <expected-sha256-prefix>" >&2
  exit 2
fi
output_file=$1
expected_prefix=$(printf '%s' "$2" | tr 'A-F' 'a-f' | tr -d ':')
case "$expected_prefix" in
  ''|*[!0-9a-f]*) echo "::error::正式证书 SHA-256 前缀必须是十六进制" >&2; exit 1 ;;
esac
[ -f "$output_file" ] && [ -s "$output_file" ] || { echo "::error::apksigner 输出为空或文件不存在" >&2; exit 1; }
dns=$(grep "certificate DN:" "$output_file" || true)
shas=$(grep "certificate SHA-256 digest:" "$output_file" | awk '{print $NF}' | tr 'A-F' 'a-f' | tr -d ':' || true)
[ -n "$dns" ] || { echo "::error::apksigner 输出里没有证书 DN" >&2; exit 1; }
[ -n "$shas" ] || { echo "::error::apksigner 输出里没有证书 SHA-256" >&2; exit 1; }
dn_count=$(printf '%s\n' "$dns" | awk 'END { print NR }')
sha_count=$(printf '%s\n' "$shas" | awk 'END { print NR }')
[ "$dn_count" -eq "$sha_count" ] || { echo "::error::证书 DN 与 SHA-256 条目数量不一致" >&2; exit 1; }
while IFS= read -r line; do
  printf '%s\n' "$line" | grep -Eq '(: |, )CN=Nyra(,|$)' || { echo "::error::签名者不是 CN=Nyra：$line" >&2; exit 1; }
done <<EOF
$dns
EOF
while IFS= read -r sha; do
  case "$sha" in
    *[!0-9a-f]*|'') echo "::error::证书 SHA-256 格式无效" >&2; exit 1 ;;
  esac
  [ "${#sha}" -eq 64 ] || { echo "::error::证书 SHA-256 长度无效" >&2; exit 1; }
  case "$sha" in
    "$expected_prefix"*) ;;
    *) echo "::error::证书 SHA-256 不以 $expected_prefix 开头，不是正式证书" >&2; exit 1 ;;
  esac
done <<EOF
$shas
EOF
first_sha=$(printf '%s\n' "$shas" | head -1)
echo "证书 SHA-256：$first_sha（所有签名者均为 CN=Nyra，且匹配正式证书前缀）"
