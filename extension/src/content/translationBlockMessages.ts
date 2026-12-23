import { TRANSLATION_BLOCK_MESSAGE, TRANSLATION_BLOCK_EVENT, TRANSLATION_BLOCK_WATCHDOG_MS } from "../translationBlockContract";
import type { BlockMessageEnvelope, BlockReducerEvent } from "../translationBlockContract";
import type { PortLike, PrefetchClock } from "./translation_prefetch_scheduler";
import type { ContentRuntime, RuntimeSend } from "./ports";
import type { RuntimeMessageListener } from "./types";

interface BlockMessagePortDeps {
  send: RuntimeSend;
  onMessage: ContentRuntime["runtime"]["onMessage"];
  clock: Pick<PrefetchClock, "setTimeout" | "clearTimeout">;
}

export function createBlockMessagePort({ send, onMessage, clock }: BlockMessagePortDeps): PortLike {
  const messages = new Set<(event: BlockReducerEvent) => void>();
  const disconnected = new Set<() => void>();
  const transportFailures = new Set<() => void>();
  let blockId: string | undefined;
  let closed = false;
  let timer: number | undefined;

  function close(): void {
    closed = true;
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = undefined;
    onMessage.removeListener(receive);
  }
  function interrupt(): void {
    if (closed) return;
    close();
    for (const listener of disconnected) listener();
  }
  /** 开块消息没送达：不是 worker 在途回收，交给调度器进入冷却，避免无冷却重开。 */
  function transportFailed(): void {
    if (closed) return;
    close();
    for (const listener of transportFailures) listener();
  }
  async function transmit(message: BlockMessageEnvelope["message"]): Promise<void> {
    const response = await send<{ ok: boolean } | undefined>({ type: TRANSLATION_BLOCK_MESSAGE, message } satisfies BlockMessageEnvelope);
    if (response?.ok) return;
    if (message.type === "block.open") transportFailed();
    else interrupt();
  }
  function disconnect(): void {
    if (closed) return;
    close();
    if (blockId !== undefined) void transmit({ type: "block.abandon", blockId }).catch(interrupt);
  }
  function resetWatchdog(): void {
    if (timer !== undefined) clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      disconnect();
      for (const listener of disconnected) listener();
    }, TRANSLATION_BLOCK_WATCHDOG_MS);
  }
  const receive: RuntimeMessageListener = (raw) => {
    if (closed || typeof raw !== "object" || raw === null) return;
    const envelope = raw as { type?: unknown; message?: unknown };
    if (envelope.type !== TRANSLATION_BLOCK_EVENT || typeof envelope.message !== "object" || envelope.message === null) return;
    const event = envelope.message as BlockReducerEvent;
    if (event.blockId !== blockId) return;
    if (event.type === "block.completed" || event.type === "block.failed" || event.type === "block.interrupted") close();
    else resetWatchdog();
    for (const listener of messages) listener(event);
  };
  return {
    postMessage(message) {
      if (closed) return;
      if (message.type === "block.open") {
        blockId = message.blockId;
        onMessage.addListener(receive);
        resetWatchdog();
        void transmit(message).catch(transportFailed);
      } else if (message.type === "block.cancel") {
        void transmit(message).catch(interrupt);
      }
    },
    disconnect,
    onMessage: { addListener: listener => { messages.add(listener); }, removeListener: listener => { messages.delete(listener); } },
    onDisconnect: { addListener: listener => { disconnected.add(listener); }, removeListener: listener => { disconnected.delete(listener); } },
    onTransportFailure: { addListener: listener => { transportFailures.add(listener); }, removeListener: listener => { transportFailures.delete(listener); } }
  };
}
