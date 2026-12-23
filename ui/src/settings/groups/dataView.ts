import { nextTick, type Ref } from "vue";
import type { DiagnosticsController } from "../usage/useDiagnostics";

export interface ScrollPort {
  read(): number;
  write(top: number): void;
}

type DetailPort = Pick<DiagnosticsController, "selectRecord">;

/** 打开详情：先记下阅读位置并滚回顶部，选中与读取仍由控制器负责 */
export function openDetail(id: string, diagnostics: DetailPort, scroll: ScrollPort, position: Ref<number>): void {
  position.value = scroll.read();
  scroll.write(0);
  void diagnostics.selectRecord(id);
}


/** 手动刷新：新记录只在刷新后进入列表，刷新完成回到刷新前的阅读位置，不打断阅读 */
export async function refreshKeepingPosition(
  diagnostics: Pick<DiagnosticsController, "refreshNow">, scroll: ScrollPort,
): Promise<void> {
  const top = scroll.read();
  await diagnostics.refreshNow();
  await nextTick();
  scroll.write(top);
}

