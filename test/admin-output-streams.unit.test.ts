/** CI TIER: unit-pure. Checks the admin source and command tree without running commands. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { adminCommand } from "../src/commands/admin";

const path = "src/commands/admin.ts";
const source = ts.createSourceFile(
  path,
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const findingsMarker = "// stdout report: a non-zero exit here signals findings";
// The collaborations CLI test reads these report lines on stdout.
const collaborationReportLines = new Set([
  "`Stopped early: ${res.stopped}`",
  '`GitHub could not be read for: ${res.unavailable.join(", ")} (nothing recorded)`',
  '`Not settled: ${[...unsettled].map(([outcome, n]) => `${outcome}=${n}`).join(" ")}`',
]);

function location(node: ts.Node): string {
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return `${path}:${line + 1}`;
}

function visit(node: ts.Node, check: (node: ts.Node) => void): void {
  check(node);
  ts.forEachChild(node, (child) => visit(child, check));
}

function isMember(node: ts.Node, object: string, property: string): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === object &&
    node.name.text === property
  );
}

function isStdoutCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    (isMember(node.expression, "console", "log") || isMember(node.expression, "console", "info"))
  );
}

function isRedCall(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  for (
    let callee = node.expression;
    ts.isPropertyAccessExpression(callee);
    callee = callee.expression
  ) {
    if (isMember(callee, "chalk", "red")) return true;
  }
  return false;
}

function isCollaborationReportLine(red: ts.CallExpression): boolean {
  const enclosingFunction = ts.findAncestor(red, ts.isFunctionDeclaration);
  const message = red.arguments[0];
  return (
    enclosingFunction?.name?.text === "printCollaborations" &&
    message !== undefined &&
    collaborationReportLines.has(message.getText(source))
  );
}

function isNonzeroExit(node: ts.Expression): boolean {
  let code: ts.Expression | undefined;
  if (ts.isCallExpression(node) && isMember(node.expression, "process", "exit")) {
    code = node.arguments[0];
  } else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    isMember(node.left, "process", "exitCode")
  ) {
    code = node.right;
  }
  return code !== undefined && ts.isNumericLiteral(code) && Number(code.text) >= 1;
}

function reportsFindings(statement: ts.Statement): boolean {
  const comments = ts.getLeadingCommentRanges(source.text, statement.getFullStart()) ?? [];
  return comments.some(({ pos, end }) => source.text.slice(pos, end) === findingsMarker);
}

test("red diagnostics go to stderr", () => {
  const violations: string[] = [];
  visit(source, (node) => {
    if (!isStdoutCall(node)) return;
    const message = node.arguments[0];
    if (message && isRedCall(message) && !isCollaborationReportLine(message)) {
      violations.push(`${location(node)} red diagnostic on stdout`);
    }
  });
  expect(violations).toEqual([]);
});

test("stdout before a non-zero exit is reserved for marked findings reports", () => {
  const violations: string[] = [];
  visit(source, (node) => {
    if (!ts.isBlock(node) && !ts.isCaseOrDefaultClause(node) && !ts.isSourceFile(node)) return;

    const stdout: ts.ExpressionStatement[] = [];
    for (const statement of node.statements) {
      if (!ts.isExpressionStatement(statement)) continue;
      if (isStdoutCall(statement.expression)) stdout.push(statement);
      if (isNonzeroExit(statement.expression) && !reportsFindings(statement)) {
        for (const output of stdout) {
          violations.push(
            `${location(output)} stdout before non-zero exit at ${location(statement)}`,
          );
        }
      }
    }
  });
  expect(violations).toEqual([]);
});

test("exactly three non-zero exits are marked as findings reports", () => {
  const markers = source.text
    .split("\n")
    .flatMap((line, index) => (line.trim() === findingsMarker ? [`${path}:${index + 1}`] : []));
  expect(markers, `Findings markers at ${markers.join(", ")}`).toHaveLength(3);
});

for (const commandPath of [
  "fleet revalidate",
  "fleet enforce",
  "rework annex policy",
  "rework annex key-registration",
  "rework annex content-recovery",
]) {
  test(`admin ${commandPath} --force describes what it overrides`, () => {
    let command = adminCommand;
    for (const name of commandPath.split(" ")) {
      const child = command.commands.find((candidate) => candidate.name() === name);
      if (!child) throw new Error(`Missing ${name} in admin ${commandPath}`);
      command = child;
    }
    const force = command.options.find((option) => option.long === "--force");
    if (!force) throw new Error(`Missing --force in admin ${commandPath}`);
    expect(force.description).not.toContain("nm000103-107");
    if (commandPath === "fleet revalidate") {
      expect(force.description).toContain("branch ruleset");
      expect(force.description).toContain("--enforce --apply");
    }
    if (commandPath === "fleet enforce") {
      expect(force.description).toBe("Act on nm000103 to nm000107 too (refused otherwise)");
    }
  });
}
