import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { translator } from "../../extension/src/i18n.ts";
import { createNetflixMenu } from "../../extension/src/content/netflixNativeMenu.ts";
import { createYouTubeNativeMenu } from "../../extension/src/content/youtubeNativeMenu.ts";
import { createDom } from "./helpers/domFixture.mjs";

const bounds = (width, height, left = 0, top = 0) => ({ left, top, width, height, right: left + width, bottom: top + height });
const options = (label) => ({
  render: () => ({ title: "Bilayer", items: [
    { id: "off", label, selected: true, disabled: false, hint: "" },
    { id: "track:missing", label: "Unavailable", selected: false, disabled: true, hint: "" },
    { id: "more", label: "More", selected: false, disabled: false, hint: "" },
  ] }),
  onAction() {}, onUnsupported() { assert.fail("valid native structure was rejected"); }, onMore() {},
});

function element(document, tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

test("D119 00fe0ac 6b38b9a 986dd79 e91b38f f17ea24 f1c4818 YouTube keeps one entry and icon across refresh and panel replacement", () => {
  const { document, window } = createDom({ href: "https://www.youtube.com/watch?v=abcdefghijk" });
  const player = element(document, "div", { id: "movie_player", rect: bounds(400, 600) });
  const menu = element(document, "div", { className: "ytp-settings-menu", rect: bounds(220, 240, 168, 320) });
  menu.style.getPropertyPriority = () => "";
  document.body.append(player);
  player.append(menu);
  const controller = createYouTubeNativeMenu({ pageWindow: window, pageDocument: document, getPlayerRoot: () => player });
  const attr = "[data-bilayer-youtube-entry]";
  const create = document.createElement;
  let panel;
  document.createElement = (tag) => {
    const node = create(tag);
    const read = node.getBoundingClientRect.bind(node);
    node.getBoundingClientRect = () => node.hasAttribute("data-bilayer-youtube-entry")
      ? bounds(200, 30, 0, 275 - panel.scrollTop) : read();
    return node;
  };
  let previous;
  let observer;
  for (const [title, off] of [["Subtitles/CC", "Off"], ["字幕 (CC)", "オフ"], ["자막", "사용 안 함"]]) {
    panel = element(document, "div", { className: "ytp-panel", rect: bounds(220, 240), scrollHeight: 360, scrollTop: 0 });
    panel.style.getPropertyPriority = () => "";
    panel.style.setProperty("width", "220px");
    panel.style.setProperty("max-width", "260px");
    const header = element(document, "div", { className: "ytp-panel-header" }, [
      element(document, "span", { className: "ytp-panel-title", textContent: title }),
    ]);
    const native = [off, "English"].map((label) => element(document, "div", { className: "ytp-menuitem" }, [
      element(document, "span", { className: "ytp-menuitem-label", textContent: label }),
    ]));
    const list = element(document, "div", { className: "ytp-panel-menu", rect: bounds(220, 200) }, native);
    panel.append(header, list);
    menu.replaceChildren(panel);
    if (observer) observer.update();
    else observer = controller.observe(options("Off"));
    const entry = panel.querySelector(attr);
    assert.ok(entry, title);
    assert.equal(panel.scrollTop, 65, "clipped entry moves the shortest distance that makes its bottom visible");
    assert.equal(entry.getBoundingClientRect().bottom, panel.getBoundingClientRect().bottom);
    assert.equal(entry.querySelectorAll(".ytp-menuitem-icon").length, 1);
    if (previous) assert.equal(previous.isConnected, false);
    for (const scroll of [0, 27, 81]) {
      entry.focus();
      list.scrollTop = scroll;
      observer.update();
      assert.equal(observer.status, "mounted");
      assert.deepEqual(panel.querySelectorAll(attr), [entry]);
      assert.equal(document.activeElement, entry);
      assert.equal(list.scrollTop, scroll);
      assert.deepEqual(panel.querySelectorAll('[data-bilayer-native-off="true"]'), [native[0]]);
      assert.equal(entry.querySelectorAll(".ytp-menuitem-icon").length, 1);
    }
    entry.dispatchEvent("click");
    const submenu = panel.querySelector("[data-bilayer-youtube-submenu]");
    assert.ok(submenu);
    for (const node of submenu.querySelectorAll("[data-bilayer-item]")) {
      assert.equal(node.querySelectorAll(".ytp-menuitem-icon").length, 1);
    }
    const offRow = submenu.querySelector('[data-bilayer-item="off"]');
    const more = submenu.querySelector('[data-bilayer-item="more"]');
    function key(key, target) {
      let prevented = false;
      submenu.dispatchEvent({ type: "keydown", target, key,
        preventDefault() { prevented = true; }, stopPropagation() {} });
      assert.equal(prevented, true);
    }
    key("ArrowDown", offRow);
    assert.equal(document.activeElement, more);
    observer.update();
    assert.equal(panel.querySelector("[data-bilayer-youtube-submenu]"), submenu);
    assert.equal(document.activeElement, more);
    key("Escape", more);
    assert.equal(document.activeElement, entry);
    assert.equal(panel.querySelector("[data-bilayer-youtube-submenu]"), null);
    player.rect = bounds(900, 600);
    menu.rect = bounds(220, 240, 668, 320);
    observer.update();
    const split = panel.querySelector("[data-bilayer-youtube-column]");
    assert.ok(split);
    assert.equal(panel.querySelector(attr), null);
    assert.ok(Number.parseFloat(panel.style.getPropertyValue("width")) > 220);
    for (const width of [900, 900, 400, 0, 400]) {
      player.rect = bounds(width, 600);
      menu.rect = bounds(220, 240, width - 232, 320);
      observer.update();
      if (width === 900) assert.equal(panel.querySelector("[data-bilayer-youtube-column]"), split);
      else {
        assert.equal(panel.querySelector("[data-bilayer-youtube-column]"), null);
        assert.equal(panel.style.getPropertyValue("width"), "220px");
        assert.equal(panel.style.getPropertyValue("max-width"), "260px");
      }
    }
    for (const hidden of ["attribute", "aria", "zero-size"]) {
      const before = panel.querySelector(attr);
      assert.ok(before);
      if (hidden === "attribute") menu.hidden = true;
      else if (hidden === "aria") panel.setAttribute("aria-hidden", "true");
      else menu.rect = bounds(0, 0);
      observer.update();
      observer.update();
      assert.equal(before.isConnected, false);
      assert.deepEqual(panel.querySelectorAll(attr), []);
      assert.equal(native[0].hasAttribute("data-bilayer-native-off"), false);
      assert.equal(panel.style.getPropertyValue("width"), "220px");
      assert.equal(panel.style.getPropertyValue("max-width"), "260px");
      menu.hidden = false;
      panel.removeAttribute("aria-hidden");
      menu.rect = bounds(220, 240, 168, 320);
      observer.update();
      assert.deepEqual(list.children.slice(0, 2), native);
      assert.equal(panel.querySelectorAll(attr).length, 1);
      assert.notEqual(panel.querySelector(attr), before);
      assert.equal(native[0].getAttribute("data-bilayer-native-off"), "true");
    }
    previous = panel.querySelector(attr);
  }
  observer.dispose();
  assert.equal(menu.querySelector(attr), null);
});

function netflixFixture() {
  const { document, window } = createDom();
  const nativeItem = (label, selected) => {
    const check = element(document, "svg");
    check.cloneNode = () => element(document, "svg");
    const item = element(document, "li", {}, [element(document, "div", {}, [
      ...(selected ? [check] : []), element(document, "span", { textContent: label }),
    ])]);
    item.setAttribute("data-uia", `subtitle-item-${selected ? "selected-" : ""}${label}`);
    return item;
  };
  const captions = element(document, "div", { className: "native-column", rect: bounds(180, 260) }, [
    element(document, "h3", { textContent: "Captions" }),
    element(document, "ul", {}, [nativeItem("Off", true), nativeItem("English", false)]),
  ]);
  const audio = element(document, "div", { className: "native-column", rect: bounds(170, 260) });
  const panel = element(document, "div", { rect: bounds(350, 260, 15, 40) }, [audio, captions]);
  document.body.append(panel);
  let playerBounds = bounds(700, 320, 0, 20);
  let controlsTop = 270;
  window.getComputedStyle = () => ({ visibility: "visible", color: "#fff", boxSizing: "border-box" });
  const menu = createNetflixMenu(window, document, {
    panel: () => panel,
    snapshot: () => ({ playerBounds, controlsBounds: bounds(playerBounds.width, 18, 0, controlsTop) }),
    observe: () => () => {},
  }, () => []);
  function geometry(width, controls, height) {
    playerBounds = bounds(width, 320, 0, 20);
    controlsTop = controls;
    panel.rect = bounds(350, height, 15, controls - height);
  }
  return { document, panel, menu, geometry, audio, captions };
}

test("D110 4ea3565 native Netflix Back text uses host locale and does not change settings UI language", async () => {
  const copy = Object.fromEntries(["en", "zh_CN"].map((locale) => [locale,
    JSON.parse(readFileSync(new URL(`../../extension/locales/${locale}.json`, import.meta.url), "utf8"))]));
  await translator.initialize({ i18n: { getUILanguage: () => "en-US" } }, { preference: "en", resources: (locale) => copy[locale] });
  await translator.ensureBundle("zh_CN");
  try {
    for (const locale of ["en", "zh_CN", "en"]) {
      translator.setNativeCopyLocale(locale);
      const { menu, panel, geometry } = netflixFixture();
      geometry(390, 240, 210);
      const controller = menu.observe(options("Off"));
      controller.update();
      panel.querySelector("[data-bilayer-entry]").dispatchEvent("click");
      assert.equal(panel.querySelector("[data-bilayer-back]").getAttribute("aria-label"), copy[locale].netflixMenuBack);
      assert.equal(translator.t("netflixMenuBack"), copy.en.netflixMenuBack);
      controller.dispose();
    }
  } finally {
    translator.setNativeCopyLocale(null);
  }
});

test("D122 a049bdaf defb3a97 Netflix menu maximum height depends on controls and player after host repositions", () => {
  const { document, panel, menu, geometry, audio, captions } = netflixFixture();
  const controller = menu.observe(options("Off"));
  controller.update();
  const injected = panel.querySelector("[data-bilayer-native-column]");
  const entry = panel.querySelector("[data-bilayer-entry]");
  assert.ok(injected && entry);
  for (const [width, controls, narrow] of [[700, 270, false], [390, 140, true], [390, 350, true], [700, 270, false]]) {
    for (const height of [260, 200, 45, 130]) {
      geometry(width, controls, height);
      controller.update();
      const available = Math.min(controls, 340) - 20 - 24;
      assert.equal(panel.style.maxHeight, `${available}px`);
      assert.equal(injected.style.maxHeight, `${available}px`);
      assert.equal(panel.children[0], audio);
      assert.equal(panel.children[1], captions);
      assert.equal(entry.hidden, !narrow);
      assert.equal(injected.hidden, narrow);
      assert.equal(injected.querySelector("ul").style.overflowY, "auto");
      assert.ok(injected.querySelector('[data-bilayer-item="more"]'));
    }
  }
  for (const height of [104, 72, 104]) {
    geometry(390, height, 60);
    controller.update();
    entry.dispatchEvent("click");
    assert.equal(injected.hidden, false);
    assert.equal(captions.hidden, true);
    const back = injected.querySelector("[data-bilayer-back]");
    assert.equal(document.activeElement, back);
    back.dispatchEvent("click");
    assert.equal(captions.hidden, false);
    assert.equal(injected.hidden, true);
    assert.equal(document.activeElement, entry);
  }
  controller.dispose();
  assert.deepEqual(panel.children, [audio, captions]);
});
