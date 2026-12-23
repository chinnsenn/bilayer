
if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then
  echo "safari-registration.sh 只应被 source，请勿直接执行。" >&2
  exit 1
fi

unregister_safari_copy() {
  local appex="$1"
  local lsregister="$2"
  local app="${appex%/Contents/PlugIns/*}"

  # 未登记也会返回非零；两项撤销都尝试，其他错误同样记录，由最终路径校验决定成败。
  pluginkit -r "$appex" \
    || printf '警告: pluginkit -r 退出码 %s: %s；继续，由第 6 步检查最终登记。\n' "$?" "$appex" >&2
  "$lsregister" -u "$app" \
    || printf '警告: lsregister -u 退出码 %s: %s；继续，由第 6 步检查最终登记。\n' "$?" "$app" >&2
}
