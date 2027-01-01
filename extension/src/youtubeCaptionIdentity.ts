// [INPUT]: 依赖 YouTube 字幕轨元数据。
// [OUTPUT]: 提供 YouTubeTrackIdentity 与 sameTrackIdentity。
// [POS]: 主世界桥和隔离世界共用的字幕身份判断。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md
export interface YouTubeTrackIdentity {
  languageCode: string;
  vssId: string;
  kind: string;
  translationLanguageCode: string;
  name: string;
}

/** tlang 必须严格相等，缺 vssId 时才比较名称。 */
export function sameTrackIdentity(left: YouTubeTrackIdentity, right: YouTubeTrackIdentity): boolean {
  return left.languageCode === right.languageCode && left.vssId === right.vssId &&
    left.kind === right.kind && left.translationLanguageCode === right.translationLanguageCode &&
    Boolean(right.vssId || !right.name || !left.name || left.name === right.name);
}
