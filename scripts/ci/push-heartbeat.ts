#!/usr/bin/env bun

import { readFile } from "node:fs/promises";

async function main(): Promise<number> {
  const token = process.env.HEARTBEAT_TOKEN;
  if (!token) {
    console.error("HEARTBEAT_TOKEN is required.");
    return 1;
  }

  const reportFile = process.argv[2];
  if (!reportFile) {
    console.error("A credential report file is required.");
    return 1;
  }

  let credentials: unknown[];
  try {
    const report = (await readFile(reportFile, "utf8")).trim();
    if (!report) {
      console.error("The credential report is empty.");
      return 1;
    }
    credentials = report.split("\n").map((line) => JSON.parse(line));
  } catch {
    console.error("Could not read the credential report.");
    return 1;
  }

  const base = process.env.HEARTBEAT_URL || "https://api.nemar.org";
  try {
    const response = await fetch(`${base.replace(/\/+$/, "")}/webhooks/heartbeat`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ credentials }),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    console.log(`HTTP ${response.status}`);
    await response.body?.cancel();
    return response.status === 204 ? 0 : 1;
  } catch {
    console.error("Could not send the credential heartbeat.");
    return 1;
  }
}

if (import.meta.main) {
  main().then((code) => process.exit(code));
}
