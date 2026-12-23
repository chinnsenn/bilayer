export function syncScrollFade(el: HTMLElement): void {
  const overflow = el.scrollWidth - el.clientWidth > 2;
  el.dataset.fadeLeft = overflow && el.scrollLeft > 2 ? "true" : "false";
  el.dataset.fadeRight = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2 ? "true" : "false";
}

export function observeScrollFade(el: HTMLElement): () => void {
  const onScroll = () => syncScrollFade(el);
  syncScrollFade(el);
  el.addEventListener("scroll", onScroll, { passive: true });
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => syncScrollFade(el)) : null;
  ro?.observe(el);
  return () => {
    el.removeEventListener("scroll", onScroll);
    ro?.disconnect();
  };
}
