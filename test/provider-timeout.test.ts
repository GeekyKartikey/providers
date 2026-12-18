import axios from "axios";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import {
  BlockfrostProvider,
  KoiosProvider,
  OfflineFetcher,
  type ProviderHttpOptions,
  YaciProvider,
} from "../src";

const asset = `${"ab".repeat(28)}cd`;
const assetHolder = { address: "addr_test1unused", quantity: "42" };
const devnet = { network: "test" };

const clients = [
  {
    name: "Blockfrost custom URL",
    request: (url: string, options?: ProviderHttpOptions) =>
      new BlockfrostProvider(url, options).fetchAssetAddresses(asset),
    expected: [assetHolder],
  },
  {
    name: "Koios custom URL",
    request: (url: string, options?: ProviderHttpOptions) =>
      new KoiosProvider(url, options).fetchAssetAddresses(asset),
    expected: [assetHolder],
  },
  {
    name: "Yaci public",
    request: (url: string, options?: ProviderHttpOptions) =>
      new YaciProvider(url, undefined, options).fetchAssetAddresses(asset),
    expected: [assetHolder],
  },
  {
    name: "Yaci admin",
    request: (url: string, options?: ProviderHttpOptions) =>
      new YaciProvider(undefined, url, options).getDevnetInfo(),
    expected: devnet,
  },
];

describe.each(clients)("$name request timeout", ({ request, expected }) => {
  const timeout = 150;
  let baseUrl: string;

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const sendResponse = () => {
      let data: unknown = [assetHolder];
      if (url.pathname.endsWith("/admin/devnet")) {
        data = devnet;
      } else if (url.pathname.endsWith("/asset_addresses")) {
        data = [{ payment_address: assetHolder.address, quantity: "42" }];
      } else if (url.searchParams.get("page") === "2") {
        data = [];
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    };

    if (
      url.pathname.startsWith("/slow/") &&
      url.searchParams.get("page") !== "2"
    ) {
      // Keep the initial response pending past the configured timeout. A later
      // response lets the regression fail promptly when run against old code.
      const timer = setTimeout(sendResponse, 600);
      res.once("close", () => clearTimeout(timer));
    } else {
      sendResponse();
    }
  });

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("rejects an accepted request that stalls", async () => {
    await expect(request(`${baseUrl}/slow`, { timeout })).rejects.toMatch(
      /"code":"ECONNABORTED"/,
    );
  });

  it("returns a normal response with a timeout set", async () => {
    await expect(request(baseUrl, { timeout })).resolves.toEqual(expected);
  });

  it("allows a slow response when the option is omitted", async () => {
    await expect(request(`${baseUrl}/slow`)).resolves.toEqual(expected);
  });
});

it("configures hosted Blockfrost without disturbing version, authentication or caching", () => {
  const projectId = "preprod-test";
  const offlineFetcher = new OfflineFetcher("preprod");
  const provider = new BlockfrostProvider(projectId, 2, {
    enableCaching: true,
    offlineFetcher,
    timeout: 500,
  });

  const { baseURL, headers, timeout } = provider["_axiosInstance"].defaults;
  expect(baseURL).toBe("https://cardano-preprod.blockfrost.io/api/v2");
  expect(headers.project_id).toBe(projectId);
  expect(timeout).toBe(500);
  expect(provider["_offlineFetcher"]).toBe(offlineFetcher);
});

it("configures hosted Koios without disturbing version or authentication", () => {
  const provider = new KoiosProvider("preprod", "test-token", 2, {
    timeout: 500,
  });

  const { baseURL, headers, timeout } = provider["_axiosInstance"].defaults;
  expect(baseURL).toBe("https://preprod.koios.rest/api/v2");
  expect(headers.Authorization).toBe("Bearer test-token");
  expect(timeout).toBe(500);
});

it("keeps the Axios default when omitted and honors an explicit zero", () => {
  const originalTimeout = axios.defaults.timeout;
  axios.defaults.timeout = 1234;
  try {
    const legacy = [
      new BlockfrostProvider("preprod-test", 0, { enableCaching: true })[
        "_axiosInstance"
      ],
      new KoiosProvider("preprod", "test-token")["_axiosInstance"],
      new YaciProvider()["_axiosInstance"],
    ];
    for (const client of legacy) {
      expect(client.defaults.timeout).toBe(1234);
    }
    const provider = new YaciProvider(undefined, "http://localhost", {
      timeout: 0,
    });
    expect(provider["_axiosInstance"].defaults.timeout).toBe(0);
    expect(provider["_adminAxiosInstance"]?.defaults.timeout).toBe(0);
  } finally {
    axios.defaults.timeout = originalTimeout;
  }
});
