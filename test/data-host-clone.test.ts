/**
 * The pieces of `nemar dataset clone` and `nemar dataset get` that read from an authenticated
 * NEMAR data host (src/lib/data-host-clone.ts, ADR 0114), against real git repositories. Which
 * data host holds a dataset is test/data-host-cli.test.ts, and the full clone with git-annex
 * test/data-host-e2e.test.ts.
 */

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CredentialHelperError,
  credentialHelperCommand,
  declaresNemarRemote,
  detectDataHostClone,
  specialRemoteOnPath,
} from "../src/lib/data-host-clone";
import { cliBaseEnv } from "./helpers/nemar-account";

// CLI and git-annex children: a slow runner needs more than the default 5 seconds.
setDefaultTimeout(60_000);

describe("credentialHelperCommand", () => {
  test("NEMAR_CREDENTIAL_HELPER names the program; the arguments are still added", () => {
    expect(credentialHelperCommand({ NEMAR_CREDENTIAL_HELPER: "my-nemar" })).toBe(
      "!my-nemar auth git-credential",
    );
    const dir = mkdtempSync(join(tmpdir(), "nemar-helper-abs-"));
    try {
      const program = join(dir, "nemar with space");
      writeFileSync(program, "#!/bin/sh\n");
      chmodSync(program, 0o755);
      expect(credentialHelperCommand({ NEMAR_CREDENTIAL_HELPER: program })).toBe(
        `!'${program}' auth git-credential`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("anything else is refused: a command line, a relative path, a missing or plain file", () => {
    const dir = mkdtempSync(join(tmpdir(), "nemar-helper-bad-"));
    try {
      const plain = join(dir, "not-executable");
      writeFileSync(plain, "x");
      chmodSync(plain, 0o644);
      for (const value of [
        "nemar auth git-credential",
        "!nemar",
        "./nemar",
        "bin/nemar",
        "../nemar",
        "nemar;rm",
        "$(id)",
        "a`b`",
        "x'y",
        join(dir, "missing"),
        plain,
        dir,
      ]) {
        expect(() => credentialHelperCommand({ NEMAR_CREDENTIAL_HELPER: value })).toThrow(
          CredentialHelperError,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("nemar on the PATH it is given is named by its bare name, so the config survives a reinstall", () => {
    const bin = mkdtempSync(join(tmpdir(), "nemar-which-"));
    try {
      writeFileSync(join(bin, "nemar"), "#!/bin/sh\n");
      chmodSync(join(bin, "nemar"), 0o755);
      expect(credentialHelperCommand({ PATH: `${bin}:/usr/bin:/bin` })).toBe(
        "!nemar auth git-credential",
      );
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });

  test("the lookup uses the PATH it is given and not the machine's", () => {
    const empty = mkdtempSync(join(tmpdir(), "nemar-no-nemar-"));
    try {
      // A PATH with no nemar in it: the answer is the running program's own path, whatever
      // this machine has installed.
      expect(credentialHelperCommand({ PATH: empty })).not.toBe("!nemar auth git-credential");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("without nemar on PATH it names the running program, quoted", () => {
    // Run as a script, as the CLI is: argv[1] is then the program's own path.
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "nemar-helper-cmd-")));
    try {
      const script = join(dir, "print-helper.ts");
      const module = join(import.meta.dir, "..", "src", "lib", "data-host-clone");
      writeFileSync(
        script,
        `import { credentialHelperCommand } from ${JSON.stringify(module)};\nconsole.log(credentialHelperCommand({}));\n`,
      );
      const done = Bun.spawnSync([process.execPath, script], {
        env: { PATH: "/nonexistent", HOME: dir },
      });
      const command = done.stdout.toString().trim();
      expect(command).toBe(`!'${process.execPath}' '${script}' auth git-credential`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("specialRemoteOnPath", () => {
  test("looks in the PATH it is given", () => {
    const bin = mkdtempSync(join(tmpdir(), "nemar-remote-path-"));
    try {
      expect(specialRemoteOnPath({ PATH: bin })).toBe(false);
      writeFileSync(join(bin, "git-annex-remote-nemar"), "#!/bin/sh\n");
      chmodSync(join(bin, "git-annex-remote-nemar"), 0o755);
      expect(specialRemoteOnPath({ PATH: bin })).toBe(true);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("repositories", () => {
  let root: string;
  const gitEnv = {
    ...cliBaseEnv(),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  } as Record<string, string>;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "nemar-detect-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function repo(name: string, origin?: string, config: [string, string][] = []): string {
    const dir = join(root, name);
    const git = (...args: string[]) => {
      const done = Bun.spawnSync(["git", ...args], { cwd: dir, env: gitEnv });
      if (done.exitCode !== 0) throw new Error(done.stderr.toString());
    };
    Bun.spawnSync(["git", "init", "-q", dir], { env: gitEnv });
    if (origin) git("remote", "add", "origin", origin);
    for (const [key, value] of config) git("config", key, value);
    return dir;
  }

  const production = { env: {}, apiUrl: "https://api.nemar.org" };

  test("a clone from an allowed data host is recognized by its origin, whatever its path", async () => {
    // Where a data host keeps its repositories is its descriptor's to say, so no path is assumed.
    for (const [name, path] of [
      ["allowed", "/git/hb000001.git"],
      ["slash", "/git/hb000001.git/"],
      ["elsewhere", "/repositories/hb000001"],
    ] as const) {
      const dir = repo(name, `https://private.nemar.org${path}`);
      expect([name, await detectDataHostClone(dir, production)]).toEqual([
        name,
        "https://private.nemar.org",
      ]);
    }
  });

  test("a loopback test host is recognized", async () => {
    const env = { NEMAR_DATA_HOSTS: "http://127.0.0.1:4455" };
    const dir = repo("local", "http://127.0.0.1:4455/git/hb000001.git");
    expect(await detectDataHostClone(dir, { env, apiUrl: "https://api.nemar.org" })).toBe(
      "http://127.0.0.1:4455",
    );
  });

  test("every other origin is not a data host clone", async () => {
    const cases: [string, string | undefined][] = [
      ["github", "https://github.com/nemarDatasets/nm000104.git"],
      ["ssh", "git@github.com:nemarDatasets/nm000104.git"],
      ["lookalike", "https://private.nemar.org.evil.example/git/np099999.git"],
      ["wrong-host", "https://evil.example/git/np099999.git"],
      ["http", "http://private.nemar.org/git/np099999.git"],
      ["userinfo", "https://user:pw@private.nemar.org/git/np099999.git"],
      ["no-origin", undefined],
    ];
    for (const [name, url] of cases) {
      const dir = repo(`not-${name}`, url);
      expect([name, await detectDataHostClone(dir, production)]).toEqual([name, null]);
    }
  });

  test("a directory that is not a repository is not a data host clone", async () => {
    expect(await detectDataHostClone(root, production)).toBeNull();
  });

  test("declaresNemarRemote reads the externaltype git-annex wrote for an enabled remote", async () => {
    const withNemar = repo("declares", undefined, [
      ["remote.nemar.annex-externaltype", "nemar"],
      ["remote.nemar.annex-uuid", "00000000-0000-0000-0000-0000000000aa"],
    ]);
    expect(await declaresNemarRemote(withNemar)).toBe(true);
    const other = repo("other-type", undefined, [["remote.other.annex-externaltype", "rclone"]]);
    expect(await declaresNemarRemote(other)).toBe(false);
    expect(await declaresNemarRemote(repo("plain"))).toBe(false);
  });
});
