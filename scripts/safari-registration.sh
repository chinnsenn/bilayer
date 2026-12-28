
# [INPUT]: 物理仓库路径、扩展副本路径和 LaunchServices 工具。
# [OUTPUT]: safari_check_output_path 校验构建路径，unregister_safari_copy 撤销指定副本登记。
# [POS]: Safari 打包与安装脚本的路径和登记助手。
# [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md

if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  echo "safari-registration.sh 只应被 source，请勿直接执行。" >&2
  exit 1
fi

safari_check_output_path() {
  local root="$1"
  local path="$2"
  if [[ "$path" != "$root/"* || "$path/" == *"/../"* || "$path/" == *"/./"* ]]; then
    printf 'Unsafe Safari output path: %s\n' "$path" >&2
    return 1
  fi
  while [[ "$path" != "$root" ]]; do
    if [[ -L "$path" ]]; then
      printf 'Safari output path contains a symbolic link: %s\n' "$path" >&2
      return 1
    fi
    path="${path%/*}"
  done
}

unregister_safari_copy() {
  local appex="$1"
  local lsregister="$2"
  local app="${appex%/Contents/PlugIns/*}"

  # 未登记也会返回非零。两项撤销都尝试，并保留调用者原有的退出状态。
  pluginkit -r "$appex" \
    || printf '警告: pluginkit -r 退出码 %s: %s\n' "$?" "$appex" >&2
  "$lsregister" -u "$app" \
    || printf '警告: lsregister -u 退出码 %s: %s\n' "$?" "$app" >&2
}
