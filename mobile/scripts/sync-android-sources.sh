#!/usr/bin/env bash
# mobile/scripts/sync-android-sources.sh — 把第 11 批的 Android 源码同步进
# Capacitor 生成的 android/ 目录（第 11 批）。
#
# 为什么要这个脚本：android/ 是 `bun x cap add android` 生成的目录，
# 里面几百个生成文件不入库；Nyra 自己的 Kotlin 源码放在
# mobile/android-src/ 里入库，构建前跑一次本脚本拷进去。
#
# 顺序：bun x cap add android（只第一次）→ bun x cap sync android →
# 本脚本 → mobile/scripts/patch-android-manifest.sh → ./gradlew assembleDebug。
# 构建机上要有 JDK + Android SDK（本机 VM 上没有，编不了，见
# docs/phone-operation.md 的诚实边界）。
#
# 幂等：重复跑只覆盖同名文件；清单片段已存在就不重复插。找不到 android/
# 目录、找不到清单或找不到 <application> 时直接报错退出（fail-closed，
# 不出一个“看着同步了、装上却没服务”的包）。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/android-src"
DST="${1:-$ROOT/android}/app/src/main"

if [[ ! -d "$SRC" ]]; then
  echo "找不到 Android 源码：$SRC" >&2
  exit 1
fi
if [[ ! -d "$DST" ]]; then
  echo "找不到 Android 工程目录：$DST（先跑 bun x cap add android）" >&2
  exit 1
fi

# Kotlin 源码 + 资源（res/xml 服务配置、res/values 文案）。
mkdir -p "$DST/java/dev/nyra/mobile" "$DST/res/xml" "$DST/res/values"
cp "$SRC/java/dev/nyra/mobile/"*.kt "$DST/java/dev/nyra/mobile/"
cp "$SRC/res/xml/accessibility_service_config.xml" "$DST/res/xml/"
cp "$SRC/res/values/strings.xml" "$DST/res/values/"
echo "已同步 Kotlin 源码与资源到 $DST"

# 清单：服务与自检 Activity 声明（只插一次）。
MANIFEST="$DST/AndroidManifest.xml"
SNIPPET="$SRC/AndroidManifest-service-snippet.xml"
if [[ ! -f "$MANIFEST" ]]; then
  echo "找不到 Android 清单：$MANIFEST" >&2
  exit 1
fi
if grep -q 'NyraAccessibilityService' "$MANIFEST"; then
  echo "服务声明已在 $MANIFEST，无需重复加"
else
  if ! grep -q '</application>' "$MANIFEST"; then
    echo "清单里没有 </application>：$MANIFEST" >&2
    exit 1
  fi
  # 把片段插到 </application> 之前（去掉片段首尾的 XML 注释行）。
  grep -v '^<!--' "$SNIPPET" | grep -v '^-->$' > /tmp/nyra-manifest-snippet.tmp
  sed -i '/<\/application>/r /tmp/nyra-manifest-snippet.tmp' "$MANIFEST"
  rm -f /tmp/nyra-manifest-snippet.tmp
  grep -q 'NyraAccessibilityService' "$MANIFEST" \
    || { echo "服务声明没写进去：$MANIFEST" >&2; exit 1; }
  echo "已加服务声明到 $MANIFEST"
fi
