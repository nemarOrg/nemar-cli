/**
 * The allow-list of authenticated NEMAR data hosts (src/lib/data-hosts.ts, ADR 0114): the one
 * place that says where this CLI may send its API key besides the API itself.
 *
 * Pure functions over explicit environments and API URLs, so each API host's default and each way
 * `NEMAR_DATA_HOSTS` can be written or misspelled is a row in a table.
 */

import { describe, expect, test } from "bun:test";
import { API_URL_OVERRIDE_ENV } from "../src/lib/api/client";
import {
  DEV_DATA_HOST,
  PRODUCTION_DATA_HOST,
  allowedDataHosts,
  dataHostForApi,
  dataHostOriginOfUrl,
  dataHostTimeoutMs,
  describeError,
  isAllowedDataHost,
  isDataHostDatasetId,
  isPermittedTransport,
  parseDataHostList,
  parseDataHostOrigin,
  rejectedDataHostEntries,
  vetDataHostOrigin,
} from "../src/lib/data-hosts";

const PRODUCTION_API = "https://api.nemar.org";
const STAGING_WORKER = "https://nemar-api-dev.sccn-org.workers.dev";

describe("the default data host derives from the API host", () => {
  test("the production API allows the production data host and nothing else", () => {
    expect(allowedDataHosts({ env: {}, apiUrl: PRODUCTION_API })).toEqual([PRODUCTION_DATA_HOST]);
    expect(PRODUCTION_DATA_HOST).toBe("https://private.nemar.org");
  });

  test("the staging API allows the staging data host and not the production one", () => {
    expect(allowedDataHosts({ env: {}, apiUrl: STAGING_WORKER })).toEqual([DEV_DATA_HOST]);
    expect(DEV_DATA_HOST).toBe("https://private-test.nemar.org");
    expect(isAllowedDataHost(PRODUCTION_DATA_HOST, { env: {}, apiUrl: STAGING_WORKER })).toBe(
      false,
    );
    expect(isAllowedDataHost(DEV_DATA_HOST, { env: {}, apiUrl: PRODUCTION_API })).toBe(false);
  });

  // Each API host spelling and the data host it gives; null is no default at all.
  const table: [string, string | null][] = [
    ["https://api.nemar.org", PRODUCTION_DATA_HOST],
    ["https://api.nemar.org/", PRODUCTION_DATA_HOST],
    ["https://API.Nemar.ORG.", PRODUCTION_DATA_HOST],
    ["https://api.nemar.org:443/nemar", PRODUCTION_DATA_HOST],
    ["https://nemar-api.sccn-org.workers.dev", PRODUCTION_DATA_HOST],
    ["https://api-test.nemar.org", DEV_DATA_HOST],
    ["https://nemar-api-dev.sccn-org.workers.dev/", DEV_DATA_HOST],
    ["https://nemar-api-dev.sccn-org.workers.dev/nemar", DEV_DATA_HOST],
    ["http://api.nemar.org", null],
    ["https://api.nemar.org:8443", null],
    ["https://user:pw@api.nemar.org", null],
    ["https://api.nemar.org.evil.example", null],
    ["https://api.osc.earth/nemar", null],
    ["https://private.nemar.org", null],
    ["http://127.0.0.1:8787", null],
    ["http://localhost:8787", null],
    ["https://api.example.org", null],
    ["api.nemar.org", null],
    ["not a url", null],
    ["", null],
  ];
  for (const [apiUrl, expected] of table) {
    test(`${JSON.stringify(apiUrl)} gives ${expected ?? "no data host"}`, () => {
      expect(dataHostForApi(apiUrl)).toBe(expected);
      expect(allowedDataHosts({ env: {}, apiUrl })).toEqual(expected === null ? [] : [expected]);
    });
  }

  test("with no apiUrl given, the API URL the CLI is using decides, not the build", () => {
    // Tests run from source, a production build: the old build default would allow
    // private.nemar.org here whatever API the key was meant for (#2822).
    const saved = process.env[API_URL_OVERRIDE_ENV];
    try {
      process.env[API_URL_OVERRIDE_ENV] = STAGING_WORKER;
      expect(allowedDataHosts({ env: {} })).toEqual([DEV_DATA_HOST]);
      expect(isAllowedDataHost(PRODUCTION_DATA_HOST, { env: {} })).toBe(false);
      process.env[API_URL_OVERRIDE_ENV] = "http://127.0.0.1:9";
      expect(allowedDataHosts({ env: {} })).toEqual([]);
      process.env[API_URL_OVERRIDE_ENV] = PRODUCTION_API;
      expect(allowedDataHosts({ env: {} })).toEqual([PRODUCTION_DATA_HOST]);
    } finally {
      if (saved === undefined) Reflect.deleteProperty(process.env, API_URL_OVERRIDE_ENV);
      else process.env[API_URL_OVERRIDE_ENV] = saved;
    }
  });
});

describe("NEMAR_DATA_HOSTS cannot add a production host under a non-production API", () => {
  for (const entry of [
    "https://private.nemar.org",
    "https://PRIVATE.nemar.org.",
    "https://private.nemar.org:8443",
    "https://api.nemar.org",
    "https://nemar-api.sccn-org.workers.dev",
  ]) {
    test(`${JSON.stringify(entry)} is refused and reported with the staging API`, () => {
      const env = { NEMAR_DATA_HOSTS: `${entry},https://staging.example.org` };
      const options = { env, apiUrl: STAGING_WORKER };
      expect(allowedDataHosts(options)).toEqual([DEV_DATA_HOST, "https://staging.example.org"]);
      expect(rejectedDataHostEntries(options)).toEqual([entry]);
    });
  }

  test("it is refused with no API data host and with NEMAR_DATA_HOSTS_ONLY too", () => {
    for (const env of [
      { NEMAR_DATA_HOSTS: "https://private.nemar.org" },
      { NEMAR_DATA_HOSTS: "https://private.nemar.org", NEMAR_DATA_HOSTS_ONLY: "1" },
    ]) {
      const options = { env, apiUrl: "http://127.0.0.1:8787" };
      expect(allowedDataHosts(options)).toEqual([]);
      expect(isAllowedDataHost(PRODUCTION_DATA_HOST, options)).toBe(false);
      expect(rejectedDataHostEntries(options)).toEqual(["https://private.nemar.org"]);
    }
  });

  test("under the production API it is accepted, so production behaves as before", () => {
    const env = { NEMAR_DATA_HOSTS: "https://private.nemar.org", NEMAR_DATA_HOSTS_ONLY: "1" };
    const options = { env, apiUrl: PRODUCTION_API };
    expect(allowedDataHosts(options)).toEqual([PRODUCTION_DATA_HOST]);
    expect(rejectedDataHostEntries(options)).toEqual([]);
  });
});

describe("NEMAR_DATA_HOSTS_ONLY", () => {
  test("1 drops the build default, leaving exactly the environment's origins", () => {
    const env = { NEMAR_DATA_HOSTS_ONLY: "1", NEMAR_DATA_HOSTS: "https://staging.example.org" };
    expect(allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })).toEqual([
      "https://staging.example.org",
    ]);
    expect(isAllowedDataHost(PRODUCTION_DATA_HOST, { env, apiUrl: "https://api.nemar.org" })).toBe(
      false,
    );
  });

  test("with no origins it leaves an empty list: nothing is allowed", () => {
    expect(
      allowedDataHosts({ env: { NEMAR_DATA_HOSTS_ONLY: "1" }, apiUrl: "https://api.nemar.org" }),
    ).toEqual([]);
  });

  test("only the exact value 1 narrows the list", () => {
    for (const value of ["", "0", "true", "yes", "TRUE", " 1"]) {
      const env = { NEMAR_DATA_HOSTS_ONLY: value };
      expect([value, allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })]).toEqual([
        value,
        [PRODUCTION_DATA_HOST],
      ]);
    }
  });
});

describe("NEMAR_DATA_HOSTS", () => {
  test("adds origins after the defaults, once each, in order", () => {
    const env = {
      NEMAR_DATA_HOSTS:
        "https://staging.example.org, https://other.example.org:8443,https://staging.example.org",
    };
    expect(allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })).toEqual([
      PRODUCTION_DATA_HOST,
      "https://staging.example.org",
      "https://other.example.org:8443",
    ]);
  });

  test("an entry that repeats a default adds nothing", () => {
    const env = { NEMAR_DATA_HOSTS: "https://private.nemar.org/" };
    expect(allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })).toEqual([
      PRODUCTION_DATA_HOST,
    ]);
  });

  test("normalizes case and a default port, so equivalent spellings compare equal", () => {
    const env = { NEMAR_DATA_HOSTS: "HTTPS://Staging.Example.ORG:443" };
    expect(allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })).toContain(
      "https://staging.example.org",
    );
    expect(
      isAllowedDataHost("https://STAGING.example.org", { env, apiUrl: "https://api.nemar.org" }),
    ).toBe(true);
  });

  test("loopback http is accepted, and only loopback", () => {
    const env = {
      NEMAR_DATA_HOSTS: "http://127.0.0.1:8787,http://localhost:9000,http://[::1]:9100",
    };
    expect(allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })).toEqual([
      PRODUCTION_DATA_HOST,
      "http://127.0.0.1:8787",
      "http://localhost:9000",
      "http://[::1]:9100",
    ]);
  });

  const refused = [
    "http://example.com",
    "http://192.168.0.5:8080",
    "http://10.0.0.1",
    "http://127.0.0.1.example.com",
    "http://localhost.example.com",
    "https://example.org/path",
    "https://example.org/?x=1",
    "https://example.org#frag",
    "https://user:pw@example.org",
    "ftp://example.org",
    "file:///etc/passwd",
    "example.org",
    "not a url",
    "//example.org",
  ];

  for (const entry of refused) {
    test(`refuses ${JSON.stringify(entry)} and reports it`, () => {
      const env = { NEMAR_DATA_HOSTS: entry };
      expect(allowedDataHosts({ env, apiUrl: "https://api.nemar.org" })).toEqual([
        PRODUCTION_DATA_HOST,
      ]);
      expect(rejectedDataHostEntries({ env, apiUrl: PRODUCTION_API })).toEqual([entry]);
    });
  }

  test("empty, blank and missing values add nothing and reject nothing", () => {
    for (const value of [undefined, "", "   ", " , ,"]) {
      expect(parseDataHostList(value)).toEqual({ origins: [], rejected: [] });
    }
  });

  test("one bad entry does not spoil its neighbours", () => {
    const parsed = parseDataHostList(
      "https://a.example.org,http://evil.example,https://b.example.org",
    );
    expect(parsed.origins).toEqual(["https://a.example.org", "https://b.example.org"]);
    expect(parsed.rejected).toEqual(["http://evil.example"]);
  });
});

describe("parseDataHostOrigin", () => {
  test("a bare origin, with or without the trailing slash", () => {
    expect(parseDataHostOrigin("https://private.nemar.org")).toBe("https://private.nemar.org");
    expect(parseDataHostOrigin(" https://private.nemar.org/ ")).toBe("https://private.nemar.org");
  });

  test("anything beyond an origin is refused", () => {
    for (const value of [
      "",
      "https://",
      "https://private.nemar.org/git",
      "https://private.nemar.org?",
      "https://private.nemar.org/?",
      "https://private.nemar.org#",
      "https://@private.nemar.org",
      "https://u:p@private.nemar.org",
    ]) {
      expect([value, parseDataHostOrigin(value)]).toEqual([value, null]);
    }
  });
});

describe("isAllowedDataHost compares origins exactly", () => {
  const options = { env: {}, apiUrl: "https://api.nemar.org" };

  test("the listed origin", () => {
    expect(isAllowedDataHost("https://private.nemar.org", options)).toBe(true);
  });

  test("a different scheme, host, subdomain or port is another origin", () => {
    for (const value of [
      "http://private.nemar.org",
      "https://private.nemar.org:8443",
      "https://sub.private.nemar.org",
      "https://private.nemar.org.example.org",
      "https://nemar.org",
      "https://private-test.nemar.org",
      "https://api.nemar.org",
    ]) {
      expect([value, isAllowedDataHost(value, options)]).toEqual([value, false]);
    }
  });

  test("a loopback http host is allowed only on the port the environment names", () => {
    const env = { NEMAR_DATA_HOSTS: "http://127.0.0.1:8787" };
    expect(
      isAllowedDataHost("http://127.0.0.1:8787", { env, apiUrl: "https://api.nemar.org" }),
    ).toBe(true);
    expect(
      isAllowedDataHost("http://127.0.0.1:8788", { env, apiUrl: "https://api.nemar.org" }),
    ).toBe(false);
    expect(
      isAllowedDataHost("http://localhost:8787", { env, apiUrl: "https://api.nemar.org" }),
    ).toBe(false);
    expect(isAllowedDataHost("http://127.0.0.1:8787", options)).toBe(false);
  });
});

describe("dataHostOriginOfUrl", () => {
  const options = { env: {}, apiUrl: "https://api.nemar.org" };

  test("a repository URL on an allowed origin gives that origin", () => {
    expect(dataHostOriginOfUrl("https://private.nemar.org/git/np099999.git", options)).toBe(
      "https://private.nemar.org",
    );
  });

  test("other hosts, credentials in the URL and non-URLs give null", () => {
    for (const url of [
      "https://github.com/nemarDatasets/nm000104.git",
      "git@github.com:nemarDatasets/nm000104.git",
      "https://evil.example/git/np099999.git",
      "https://user:pw@private.nemar.org/git/np099999.git",
      "http://private.nemar.org/git/np099999.git",
      "/some/local/path",
      "",
    ]) {
      expect([url, dataHostOriginOfUrl(url, options)]).toEqual([url, null]);
    }
  });
});

describe("isPermittedTransport", () => {
  test("https is always permitted", () => {
    expect(
      isPermittedTransport(
        new URL("https://storage.example.org/x?sig=1"),
        "https://private.nemar.org",
      ),
    ).toBe(true);
  });

  test("http is permitted only on loopback and only for a loopback http data host", () => {
    const local = "http://127.0.0.1:8787";
    expect(isPermittedTransport(new URL("http://127.0.0.1:9000/blob"), local)).toBe(true);
    expect(isPermittedTransport(new URL("http://localhost:9000/blob"), local)).toBe(true);
    expect(isPermittedTransport(new URL("http://example.org/blob"), local)).toBe(false);
    expect(
      isPermittedTransport(new URL("http://127.0.0.1:9000/blob"), "https://private.nemar.org"),
    ).toBe(false);
  });

  test("other schemes are never permitted", () => {
    for (const url of [
      "ftp://example.org/x",
      "file:///etc/passwd",
      "data:text/plain,x",
      "ws://127.0.0.1/x",
    ]) {
      expect([url, isPermittedTransport(new URL(url), "http://127.0.0.1:8787")]).toEqual([
        url,
        false,
      ]);
    }
  });
});

describe("dataset ids", () => {
  test("two or three lower-case letters and six digits", () => {
    for (const id of ["np099999", "nm000104", "xyz123456", "ab000001"]) {
      expect([id, isDataHostDatasetId(id)]).toEqual([id, true]);
    }
  });

  test("anything else is not one", () => {
    for (const id of [
      "NP099999",
      "np99999",
      "np0999999",
      "n1099999",
      "abcd123456",
      "np09999a",
      "np099999\n",
      " np099999",
      "../np099999",
      "",
    ]) {
      expect([id, isDataHostDatasetId(id)]).toEqual([id, false]);
    }
  });
});

describe("vetDataHostOrigin", () => {
  const options = {
    env: { NEMAR_DATA_HOSTS: "https://staging.example.org" },
    apiUrl: "https://api.nemar.org",
  };

  test("gives the origin the list holds, normalized, and nothing for any other", () => {
    expect(vetDataHostOrigin("https://private.nemar.org/", options)).toBe(
      "https://private.nemar.org",
    );
    expect(vetDataHostOrigin("HTTPS://Staging.Example.org:443", options)).toBe(
      "https://staging.example.org",
    );
    for (const value of [
      "https://evil.example",
      "http://private.nemar.org",
      "private.nemar.org",
      "",
    ]) {
      expect([value, vetDataHostOrigin(value, options)]).toEqual([value, null]);
    }
  });
});

describe("dataHostTimeoutMs", () => {
  test("is the default unless the environment shortens it", () => {
    expect(dataHostTimeoutMs(60_000, {})).toBe(60_000);
    expect(dataHostTimeoutMs(60_000, { NEMAR_DATA_HOST_TIMEOUT_MS: "300" })).toBe(300);
  });

  test("can never lengthen it, and a value that is not a positive whole number is ignored", () => {
    for (const value of ["60000", "70000", "1e3", "-5", "0", "12.5", "", " 300", "abc"]) {
      expect([value, dataHostTimeoutMs(60_000, { NEMAR_DATA_HOST_TIMEOUT_MS: value })]).toEqual([
        value,
        60_000,
      ]);
    }
  });
});

describe("describeError", () => {
  const withCode = (code: unknown, name = "Error") => {
    const error = new Error("GET https://secret.example/x?sig=abc failed");
    error.name = name;
    (error as { code?: unknown }).code = code;
    return error;
  };

  test("the class, plus a code that looks like an operating-system or TLS code", () => {
    expect(describeError(withCode("ECONNREFUSED"))).toBe("Error ECONNREFUSED");
    expect(describeError(withCode("ENOTFOUND", "TypeError"))).toBe("TypeError ENOTFOUND");
    expect(describeError(withCode("CERT_HAS_EXPIRED"))).toBe("Error CERT_HAS_EXPIRED");
    expect(describeError(withCode("ENOSPC"))).toBe("Error ENOSPC");
  });

  test("never the message, and no code that does not match the shape", () => {
    for (const code of [
      "connection refused",
      "https://x.example/?k=1",
      "ConnectionRefused",
      "E",
      "",
      7,
      undefined,
    ]) {
      expect(describeError(withCode(code))).toBe("Error");
    }
    expect(describeError(withCode("ECONNREFUSED"))).not.toContain("secret.example");
    expect(describeError("a string")).toBe("error");
  });
});
