#!/usr/bin/env bun
/**
 * Mint a heartbeat push token (the ADR "Every scheduled job reports to one heartbeat ledger").
 *
 *   HEARTBEAT_PUSH_SECRET=... bun scripts/ops/mint-heartbeat-token.ts <source> [--format header|token]
 *
 * `<source>` is one of the registry's PUSH SOURCES (`host:hallu`, `host:nemaring`, `ci:nemar-cli`).
 * The token is `<source>.<hex>`, HMAC-SHA256 of `HEARTBEAT_PUSH_SECRET` over the source's name, the
 * same function `POST /webhooks/heartbeat` checks it with (`heartbeatPushToken`).
 *
 * `--format header` (the default) prints `Authorization: Bearer <token>` and a newline, the line
 * `scripts/ops/heartbeat-run.sh` hands to curl from a 0600 file; `--format token` prints the token
 * alone, with no newline, for `gh secret set`.
 *
 * The token is only ever piped: the script refuses (exit 2) when stdout is a terminal, so it never
 * lands in a scrollback or a screen share. It also exits 2, printing nothing on stdout, for a missing
 * or short secret, an unknown source or a bad argument. It reads the secret from the environment
 * only, never from an argument, and never prints it.
 */

import {
  MIN_HEARTBEAT_SECRET_LENGTH,
  heartbeatPushToken,
} from "../../backend/src/routes/callbacks/heartbeat";
import { PUSH_SOURCES } from "../../backend/src/services/heartbeat-registry";

const USAGE =
  "usage: HEARTBEAT_PUSH_SECRET=... bun scripts/ops/mint-heartbeat-token.ts <source> [--format header|token]";

function refuse(message: string): never {
  process.stderr.write(`mint-heartbeat-token: ${message}\n`);
  process.exit(2);
}

function parseArgs(argv: string[]): { source: string; format: "header" | "token" } {
  let source: string | undefined;
  let format = "header";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === "--format") {
      format = argv[++i] ?? "";
    } else if (arg.startsWith("--format=")) {
      format = arg.slice("--format=".length);
    } else if (arg.startsWith("-") || source !== undefined) {
      refuse(USAGE);
    } else {
      source = arg;
    }
  }
  if (source === undefined) refuse(USAGE);
  if (format !== "header" && format !== "token") refuse(USAGE);
  return { source, format };
}

const { source, format } = parseArgs(process.argv.slice(2));
if (process.stdout.isTTY) {
  refuse(
    "refusing to print a token to a terminal; pipe it into a 0600 file or into `gh secret set`",
  );
}
if (!PUSH_SOURCES.includes(source)) {
  refuse(`unknown source; the push sources are ${PUSH_SOURCES.join(", ")}`);
}
const secret = process.env.HEARTBEAT_PUSH_SECRET ?? "";
if (secret.length < MIN_HEARTBEAT_SECRET_LENGTH) {
  refuse(
    `HEARTBEAT_PUSH_SECRET is unset or shorter than ${MIN_HEARTBEAT_SECRET_LENGTH} characters`,
  );
}
const token = await heartbeatPushToken(secret, source);
process.stdout.write(format === "token" ? token : `Authorization: Bearer ${token}\n`);
