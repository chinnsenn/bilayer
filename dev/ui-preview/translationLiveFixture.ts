import type { ActiveTranslationBlock, LiveTranslationCuePreview, PlaybackDiagnosticsState } from "../../extension/src/diagnosticsTypes";

export const liveScenes = ["streaming", "waiting", "repairing", "cached", "idle"] as const;
export type LiveScene = (typeof liveScenes)[number];

export function parseLiveScene(value: unknown): LiveScene {
  return liveScenes.find((scene) => scene === value) ?? "streaming";
}

const samples = [
  ["The room grew quiet as the rain began.", "雨开始下了，房间渐渐安静下来。"],
  ["We moved the chairs closer to the window.", "我们把椅子挪到了窗边。"],
  ["A light came on across the street.", "街对面亮起了一盏灯。"],
  ["For a moment, nobody said a word.", "有那么一会儿，谁也没有说话。"],
  ["Then someone opened the door.", "然后有人打开了门。"],
  ["The sound of the rain followed us inside.", "雨声跟着我们进了屋。"],
] as const;

export interface LiveFixture {
  select(scene: LiveScene): void;
  next(): void;
  cache(): void;
  repair(): void;
  snapshot(): { state: PlaybackDiagnosticsState; cues: LiveTranslationCuePreview[] };
}

export function createLiveFixture(initialScene: LiveScene): LiveFixture {
  let blocks: ActiveTranslationBlock[];
  let cues: LiveTranslationCuePreview[];
  let sequence: number;
  let head: number;
  let ahead: number;
  let translated: number;
  let hits: number;
  let source: PlaybackDiagnosticsState["source"];

  function cue(index: number, status: LiveTranslationCuePreview["status"]): LiveTranslationCuePreview {
    const [sourceText, translation] = samples[index % samples.length]!;
    return {
      key: `fixture-cue-${index}`,
      timeMs: 760_000 + index * 2_000,
      sourceText,
      translatedText: status === "translating" || status === "repairing" ? null : translation,
      status,
    };
  }

  function block(index: number, stage: ActiveTranslationBlock["stage"], accepted = 0): ActiveTranslationBlock {
    const startMs = head + 27_000 + index * 36_000;
    return { blockId: `fixture-block-${index}`, startMs, endMs: startMs + 34_000, expected: 8, accepted,
      stage, startedAt: Date.now() - 2_600, firstLineMs: stage === "waiting_first" ? null : 420 };
  }

  function select(scene: LiveScene): void {
    sequence = 2;
    head = 730_000;
    ahead = 43_000;
    translated = 48;
    hits = 12;
    source = scene === "cached" ? "cached" : "ai";
    blocks = [];
    cues = [];
    if (scene === "idle" || scene === "cached") {
      ahead = 112_000;
      if (scene === "cached") cues = [cue(sequence, "cached")];
      return;
    }
    const stage = scene === "waiting" ? "waiting_first" : scene;
    blocks = [block(0, stage, scene === "waiting" ? 0 : scene === "repairing" ? 6 : 3)];
    cues = [cue(sequence, scene === "repairing" ? "repairing" : "translating")];
    if (scene === "streaming") blocks.push(block(1, "streaming", 2));
    if (scene !== "waiting") cues.push(cue(1, "ready"), cue(0, "ready"));
  }

  select(initialScene);
  return {
    select,
    next() {
      const current = cues[0];
      if (current?.translatedText === null) {
        cues = [cue(sequence, "ready"), ...cues.slice(1)];
        translated++;
        ahead = Math.min(120_000, ahead + 2_000);
        const active = blocks[0];
        if (active) {
          const accepted = active.accepted + 1;
          blocks = accepted === active.expected ? blocks.slice(1) : [
            { ...active, accepted, stage: active.stage === "waiting_first" ? "streaming" : active.stage, firstLineMs: active.firstLineMs ?? 420 },
            ...blocks.slice(1),
          ];
        }
      } else {
        source = "ai";
        if (blocks.length === 0) blocks = [block(0, "waiting_first")];
        cues = [cue(++sequence, "translating"), ...cues].slice(0, 4);
      }
      head += 500;
    },
    cache() {
      hits++;
      source = "cached";
      cues = [cue(++sequence, "cached"), ...cues].slice(0, 4);
    },
    repair() {
      source = "ai";
      const active = blocks[0] ?? block(0, "repairing", 6);
      blocks = [{ ...active, stage: "repairing", firstLineMs: active.firstLineMs ?? 420 }, ...blocks.slice(1)];
      cues = [cue(++sequence, "repairing"), ...cues].slice(0, 4);
    },
    snapshot() {
      const state: PlaybackDiagnosticsState = {
        source, cue: { id: "fixture-playing-cue", status: "ready" }, inFlight: blocks.length,
        failure: null, retryAt: null, translatedAheadMs: ahead, providerName: "OpenAI", playbackHeadMs: head,
        activeBlocks: blocks.map((active) => ({ ...active })), avgFirstLineMs: 420, newTranslatedCues: translated, cacheHits: hits,
      };
      return { state, cues: cues.map((current) => ({ ...current })) };
    },
  };
}
