export type XiaoAiVoiceCommand =
  | { type: "play_query"; query: string }
  | { type: "next" }
  | { type: "prev" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "stop" }
  | { type: "repeat_one" }
  | { type: "repeat_all" }
  | { type: "shuffle" };

const PLAY_PREFIXES = [
  "播放歌曲",
  "播放音乐",
  "播放",
  "我想听",
  "我要听",
  "想听",
  "放一首",
  "来一首",
  "点歌",
  "放首歌",
  "放歌",
];

function cleanMusicQuery(raw: string): string {
  let q = raw.trim();
  // 去掉书名号/引号/句末标点
  q = q.replace(/[《》「」『』“”"'。！？!?.，,]+/g, " ").trim();
  // 去掉常见的「的歌」「的歌曲」「这首歌」尾缀，例如「周杰伦的歌」->「周杰伦」
  q = q.replace(/\s*(的歌曲|的歌|这首歌|的音乐)$/u, "").trim();
  return q;
}

/**
 * 解析小爱音箱识别出的用户语音文本（参考 xiaomusic 口令规则）
 */
export function parseVoiceCommand(rawQuery: string): XiaoAiVoiceCommand | null {
  const text = rawQuery
    .trim()
    .replace(/[。！？!?.，,]+$/g, "")
    .trim();
  if (!text) return null;

  if (/^(下一首|下一曲|切歌|换一首)$/.test(text)) return { type: "next" };
  if (/^(上一首|上一曲)$/.test(text)) return { type: "prev" };
  if (/^(暂停|暂停播放|先暂停)$/.test(text)) return { type: "pause" };
  if (/^(继续|继续播放|恢复播放)$/.test(text)) return { type: "resume" };
  if (/^(停止|停止播放|别放了|关闭音乐|退出播放)$/.test(text))
    return { type: "stop" };
  if (/^(单曲循环)$/.test(text)) return { type: "repeat_one" };
  if (/^(列表循环|顺序播放|全部循环)$/.test(text))
    return { type: "repeat_all" };
  if (/^(随机播放)$/.test(text)) return { type: "shuffle" };

  for (const prefix of PLAY_PREFIXES) {
    if (text.startsWith(prefix)) {
      const rest = cleanMusicQuery(text.slice(prefix.length));
      if (rest.length > 0) {
        return { type: "play_query", query: rest };
      }
    }
  }

  return null;
}
