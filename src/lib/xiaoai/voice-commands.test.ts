import { describe, expect, it } from "vitest";
import { parseVoiceCommand } from "./voice-commands";

describe("parseVoiceCommand", () => {
  it("parses play song and artist commands", () => {
    expect(parseVoiceCommand("播放周杰伦的歌")).toEqual({
      type: "play_query",
      query: "周杰伦",
    });
    expect(parseVoiceCommand("播放《晴天》")).toEqual({
      type: "play_query",
      query: "晴天",
    });
    expect(parseVoiceCommand("我想听七里香。")).toEqual({
      type: "play_query",
      query: "七里香",
    });
    expect(parseVoiceCommand("来一首稻香")).toEqual({
      type: "play_query",
      query: "稻香",
    });
  });

  it("parses playback control commands", () => {
    expect(parseVoiceCommand("下一首")).toEqual({ type: "next" });
    expect(parseVoiceCommand("上一首")).toEqual({ type: "prev" });
    expect(parseVoiceCommand("暂停播放")).toEqual({ type: "pause" });
    expect(parseVoiceCommand("继续播放")).toEqual({ type: "resume" });
    expect(parseVoiceCommand("停止播放")).toEqual({ type: "stop" });
    expect(parseVoiceCommand("单曲循环")).toEqual({ type: "repeat_one" });
    expect(parseVoiceCommand("随机播放")).toEqual({ type: "shuffle" });
  });

  it("returns null for unrelated queries", () => {
    expect(parseVoiceCommand("今天天气怎么样")).toBeNull();
    expect(parseVoiceCommand("")).toBeNull();
  });
});
