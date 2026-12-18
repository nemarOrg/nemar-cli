/** CI TIER: unit-pure. Reads source and resolves its SQL exports in-process. */
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import ts from "typescript";
import { toSqlDatetime } from "../src/lib/sql-time";

const SRC = join(import.meta.dir, "../src");
const ISO_CALL = /\btoISOString\s*\(/;
const SQL_EXPIRY_WRITE =
  /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE)\s+[\w.]+(?:\s*\([^)]*\bexpires_at\b[^)]*\)|\s+SET\b[^`";]*\bexpires_at\b)/i;

const ALLOWED: Record<string, string> = {
  "services/credential-probe.ts":
    "ISO checks the PAT header. The stored expiry comes from ledgerTime.",
};

async function importsExpirySql(source: ts.SourceFile, path: string): Promise<boolean> {
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    const names = bindings.elements
      .map((element) => (element.propertyName ?? element.name).text)
      .filter((name) => name.endsWith("_SQL"));
    if (!names.length) continue;
    const specifier = statement.moduleSpecifier.text;
    const sqlExports = await import(
      specifier.startsWith(".") ? join(dirname(path), specifier) : specifier
    );
    if (
      names.some(
        (name) => typeof sqlExports[name] === "string" && /\bexpires_at\b/i.test(sqlExports[name]),
      )
    ) {
      return true;
    }
  }
  return false;
}

test("toSqlDatetime writes UTC through whole seconds", () => {
  expect(toSqlDatetime(Date.UTC(2026, 8, 10, 11, 7, 21, 484))).toBe("2026-09-10 11:07:21");
  expect(() => toSqlDatetime(Number.NaN)).toThrow(RangeError);
});

test("expiry writers do not bind ISO text", async () => {
  const printer = ts.createPrinter({ removeComments: true });
  const flagged: string[] = [];
  for (const file of new Bun.Glob("**/*.ts").scanSync({ cwd: SRC })) {
    const path = join(SRC, file);
    const text = await readFile(path, "utf8");
    if (!ISO_CALL.test(text)) continue;
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
    const code = printer.printFile(source);
    if (
      ISO_CALL.test(code) &&
      (SQL_EXPIRY_WRITE.test(code) || (await importsExpirySql(source, path)))
    ) {
      flagged.push(file);
    }
  }
  expect(flagged.sort()).toEqual(Object.keys(ALLOWED).sort());
});
