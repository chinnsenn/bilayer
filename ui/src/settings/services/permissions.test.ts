import { afterEach, describe, expect, it } from "vitest";
import { requestEndpointPermission } from "./permissions";

type Request = { origins: string[] };
const requests: Request[] = [];
const install = (request: (r: Request) => Promise<boolean>): void => {
  requests.length = 0;
  (globalThis as Record<string, unknown>).chrome = {
    runtime: {},
    permissions: { request: (r: Request) => { requests.push(r); return request(r); } },
  };
};
afterEach(() => {
  delete (globalThis as Record<string, unknown>).chrome;
  delete (globalThis as Record<string, unknown>).browser;
});

describe("requestEndpointPermission", () => {
  it("按 协议//主机/* 申请 origins（不含端口），授权通过为 granted", async () => {
    install(async () => true);
    expect(await requestEndpointPermission("https://api.example.com:8443/v1/chat/completions")).toBe("granted");
    expect(requests).toEqual([{ origins: ["https://api.example.com/*"] }]);
  });

  it("被拒为 denied；request 抛错也收敛为 denied", async () => {
    install(async () => false);
    expect(await requestEndpointPermission("https://api.example.com/v1/chat/completions")).toBe("denied");
    install(() => { throw new Error("boom"); });
    expect(await requestEndpointPermission("https://api.example.com/v1/chat/completions")).toBe("denied");
  });

  it("Firefox 形态：返回 Promise 的 browser.permissions 同样可用，拒绝收敛为 denied", async () => {
    (globalThis as Record<string, unknown>).browser = { permissions: { request: async (...args: unknown[]) => {
      expect(args).toEqual([{ origins: ["https://api.example.com/*"] }]);
      return true;
    } } };
    expect(await requestEndpointPermission("https://api.example.com/v1/chat/completions")).toBe("granted");
    (globalThis as Record<string, unknown>).browser = { runtime: {}, permissions: { request: () => Promise.reject(new Error("no")) } };
    expect(await requestEndpointPermission("https://api.example.com/v1/chat/completions")).toBe("denied");
  });

  it("官方默认端点（空串）无法生成 origin：invalid，不发请求；无 permissions API 为 unsupported", async () => {
    install(async () => true);
    expect(await requestEndpointPermission("")).toBe("invalid");
    expect(requests).toEqual([]);
    (globalThis as Record<string, unknown>).chrome = { runtime: {} };
    expect(await requestEndpointPermission("https://api.example.com/v1/chat/completions")).toBe("unsupported");
  });
});
