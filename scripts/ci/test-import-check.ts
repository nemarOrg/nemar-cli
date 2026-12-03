#!/usr/bin/env bun
/**
 * Dangling imports in the test trees (#1444, option 2).
 *
 * Bun elides an unused import specifier before linking, so a test that imports a name its module
 * no longer exports passes `bun test` until a later edit uses the name; then the whole file dies at
 * module scope. Biome's `noUndeclaredVariables` cannot see it either, because the import declares
 * the binding. The test trees are not type-checked as a whole (most test files carry unrelated type
 * errors, and `bun-types` and `@cloudflare/workers-types` disagree about globals), so this check
 * resolves imports directly instead of filtering a full type-check's diagnostics:
 *
 * It builds one TypeScript program over every `.ts` file under the given test directories, with no
 * global types loaded, and asks the checker about each relative (`./`, `../`) or path-alias (`@/`)
 * specifier. The checker binds and resolves exports lazily, so no function body is type-checked,
 * and no unrelated type error can make the check fail or pass. Checked:
 *
 * - `import` and `export ... from` statements (named, default, namespace, `import type`, inline
 *   `type`, side-effect, `export *`): the module resolves, and it exports every named binding.
 * - `import("...")` with a string literal: the module resolves; when the call is awaited straight
 *   into an object destructure (`const { a, b: c } = await import("./m")`), each name is exported.
 * - `require("...")` and Bun's `mock.module("...", ...)` with a string literal: the module resolves.
 *
 * Not checked: members read through a namespace or a dynamic-import result (`ns.member`,
 * `(await import("./m")).member`), a specifier that is not a string literal, bare package
 * specifiers (`bun:test`, `hono`), and files outside the test directories. The `@/` alias, and
 * any other `paths`, come from `tsconfig.json` in the root directory when it has one.
 *
 *   bun run scripts/ci/test-import-check.ts [--cwd DIR] [TEST_DIR ...]
 *
 * TEST_DIR defaults to `test` and `backend/test`, relative to DIR (default: the working directory).
 * Prints one line per dangling import, `file:line: 'specifier' reason`, and exits 1 when there
 * is any; exits 0 when every import resolves; exits 2 for bad arguments, a missing test directory,
 * a test directory with no `.ts` file in it, or an unreadable `tsconfig.json`.
 */

import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

export interface DanglingImport {
  /** Path relative to the check's root directory. */
  file: string;
  line: number;
  specifier: string;
  /** The missing binding, or undefined when the module itself is missing. */
  name?: string;
  reason: string;
}

const DEFAULT_TEST_DIRS = ["test", "backend/test"];
const TS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

function isCheckedSpecifier(specifier: string): boolean {
  return specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("@/");
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(path));
    else if (entry.isFile() && TS_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      out.push(path);
    }
  }
  return out;
}

/** `require(...)` or `mock.module(...)`. */
function isRequireOrMockModule(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) return callee.text === "require";
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "mock" &&
    callee.name.text === "module"
  );
}

/**
 * The names of `const { a, b: c } = await import("./m")`, or `undefined` (resolution only) for
 * any other shape. A rest element or a computed key makes the names unknowable, so resolution only.
 */
function destructuredNames(call: ts.CallExpression): { node: ts.Node; name: string }[] | undefined {
  let node: ts.Node = call;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  if (!ts.isAwaitExpression(node.parent)) return undefined;
  const declaration = node.parent.parent;
  if (!ts.isVariableDeclaration(declaration) || !ts.isObjectBindingPattern(declaration.name)) {
    return undefined;
  }
  const names: { node: ts.Node; name: string }[] = [];
  for (const e of declaration.name.elements) {
    if (e.dotDotDotToken) return undefined;
    const key = e.propertyName ?? e.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return undefined;
    names.push({ node: e, name: key.text });
  }
  return names;
}

/** `baseUrl` and `paths` from `tsconfig.json` in `root`, read the way tsc reads them. */
export function aliasOptions(root: string): Pick<ts.CompilerOptions, "baseUrl" | "paths"> {
  const path = join(root, "tsconfig.json");
  if (!existsSync(path)) return {};
  const read = ts.readConfigFile(path, ts.sys.readFile);
  if (read.error) {
    throw new Error(`${path}: ${ts.flattenDiagnosticMessageText(read.error.messageText, "\n")}`);
  }
  const { options } = ts.convertCompilerOptionsFromJson(read.config?.compilerOptions ?? {}, root);
  if (!options.paths) return options.baseUrl ? { baseUrl: options.baseUrl } : {};
  return { baseUrl: options.baseUrl ?? root, paths: options.paths };
}

/** Find every dangling import in the `.ts` files under `testDirs`, relative to `rootDir`. */
export function findDanglingImports(
  rootDir: string,
  testDirs: readonly string[] = DEFAULT_TEST_DIRS,
): DanglingImport[] {
  const root = resolve(rootDir);
  const files: string[] = [];
  for (const dir of testDirs) {
    const abs = resolve(root, dir);
    if (!existsSync(abs) || !statSync(abs).isDirectory()) {
      throw new Error(`test directory not found: ${dir}`);
    }
    const listed = listSourceFiles(abs);
    // An empty scan passes vacuously, so it is an error: a moved or renamed test tree must not
    // turn the check into a no-op.
    if (listed.length === 0) throw new Error(`no .ts files under test directory: ${dir}`);
    files.push(...listed);
  }
  files.sort();

  // Resolution settings only, without global types: resolving a module and reading its exports
  // needs no globals, and loading both global sets is what conflicts.
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    resolveJsonModule: true,
    allowJs: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    allowImportingTsExtensions: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    ...aliasOptions(root),
  };
  const program = ts.createProgram({ rootNames: files, options });
  const checker = program.getTypeChecker();
  const found: DanglingImport[] = [];

  for (const fileName of files) {
    const sourceFile = program.getSourceFile(fileName);
    if (!sourceFile) continue;
    const file = relative(root, fileName);

    const report = (node: ts.Node, specifier: string, reason: string, name?: string) => {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      found.push({ file, line: line + 1, specifier, name, reason });
    };

    /** Check one specifier: the module resolves, and (when `names` is given) exports each name. */
    const check = (
      statement: ts.Node,
      moduleSpecifier: ts.StringLiteralLike,
      names?: { node: ts.Node; name: string }[],
    ) => {
      const specifier = moduleSpecifier.text;
      if (!isCheckedSpecifier(specifier)) return;
      const resolved = ts.resolveModuleName(specifier, fileName, options, ts.sys).resolvedModule;
      if (!resolved) {
        report(statement, specifier, "cannot resolve module");
        return;
      }
      if (!names) return;
      const moduleSymbol = checker.getSymbolAtLocation(moduleSpecifier);
      if (!moduleSymbol) {
        report(statement, specifier, "resolves to a file that is not a module");
        return;
      }
      // `export =` (a JSON file, a CommonJS-shaped module): a default import takes the whole
      // value, and a named import takes one of its properties.
      const exportEquals = moduleSymbol.exports?.get(ts.InternalSymbolName.ExportEquals);
      const hasExport = (name: string): boolean => {
        if (checker.tryGetMemberInModuleExports(name, moduleSymbol)) return true;
        if (!exportEquals) return false;
        if (name === "default") return true;
        return (
          checker.getTypeOfSymbolAtLocation(exportEquals, moduleSpecifier).getProperty(name) !==
          undefined
        );
      };
      for (const { node, name } of names) {
        if (!hasExport(name)) report(node, specifier, `has no export '${name}'`, name);
      }
    };
    const element = (e: ts.ImportSpecifier | ts.ExportSpecifier) => ({
      node: e,
      name: (e.propertyName ?? e.name).text,
    });

    for (const statement of sourceFile.statements) {
      if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
        const clause = statement.importClause;
        const names: { node: ts.Node; name: string }[] = [];
        if (clause?.name) names.push({ node: clause.name, name: "default" });
        const bindings = clause?.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) names.push(...bindings.elements.map(element));
        // A side-effect import has no clause: resolving the module is the whole check.
        check(statement, statement.moduleSpecifier, clause ? names : undefined);
      } else if (
        ts.isExportDeclaration(statement) &&
        statement.moduleSpecifier &&
        ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        const clause = statement.exportClause;
        const names = clause && ts.isNamedExports(clause) ? clause.elements.map(element) : [];
        check(statement, statement.moduleSpecifier, names);
      }
    }

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const [first] = node.arguments;
        if (first && ts.isStringLiteralLike(first)) {
          if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            check(node, first, destructuredNames(node));
          } else if (isRequireOrMockModule(node.expression)) {
            check(node, first);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return found;
}

export function formatDanglingImport(d: DanglingImport): string {
  return `${d.file}:${d.line}: '${d.specifier}' ${d.reason}`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let cwd = process.cwd();
  const dirs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--cwd") {
      const value = args[++i];
      if (!value) {
        console.error("usage: test-import-check.ts [--cwd DIR] [TEST_DIR ...]");
        process.exit(2);
      }
      cwd = value;
    } else if (args[i].startsWith("-")) {
      console.error(`unknown option: ${args[i]}`);
      process.exit(2);
    } else {
      dirs.push(args[i]);
    }
  }
  const started = performance.now();
  let found: DanglingImport[];
  try {
    found = findDanglingImports(cwd, dirs.length > 0 ? dirs : DEFAULT_TEST_DIRS);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  for (const d of found) console.error(formatDanglingImport(d));
  if (found.length > 0) {
    console.error(`${found.length} dangling import(s) in the test trees (${seconds}s)`);
    process.exit(1);
  }
  console.log(`test imports: every relative import resolves (${seconds}s)`);
}
