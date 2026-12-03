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
 * global types loaded, and for each relative (`./`, `../`) or path-alias (`@/`) specifier in an
 * `import` or `export ... from` statement, `import type` included, it asks the checker for the
 * module and for each named binding. The checker binds and resolves exports lazily, so no function
 * body is type-checked, and no unrelated type error can make the check fail or pass.
 *
 *   bun run scripts/ci/test-import-check.ts [--cwd DIR] [TEST_DIR ...]
 *
 * TEST_DIR defaults to `test` and `backend/test`, relative to DIR (default: the working directory).
 * Prints one line per dangling import, `file:line: 'specifier': reason`, and exits 1 when there
 * is any; exits 0 when every import resolves, and 2 for bad arguments.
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
    files.push(...listSourceFiles(abs));
  }
  files.sort();

  // The root tsconfig's resolution settings, without its global types: resolving a module and
  // reading its exports needs no globals, and loading both global sets is what conflicts.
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
    baseUrl: root,
    paths: { "@/*": ["src/*"] },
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

    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const moduleSpecifier = statement.moduleSpecifier;
      if (!moduleSpecifier || !ts.isStringLiteral(moduleSpecifier)) continue;
      const specifier = moduleSpecifier.text;
      if (!isCheckedSpecifier(specifier)) continue;

      const resolved = ts.resolveModuleName(specifier, fileName, options, ts.sys).resolvedModule;
      if (!resolved) {
        report(statement, specifier, "cannot resolve module");
        continue;
      }
      const moduleSymbol = checker.getSymbolAtLocation(moduleSpecifier);
      if (!moduleSymbol) {
        report(statement, specifier, "resolves to a file that is not a module");
        continue;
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
      const need = (node: ts.Node, name: string) => {
        if (!hasExport(name)) report(node, specifier, `has no export '${name}'`, name);
      };

      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (!clause) continue; // side-effect import: resolving the module is the whole check
        if (clause.name) need(clause.name, "default");
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            need(element, (element.propertyName ?? element.name).text);
          }
        }
      } else {
        const clause = statement.exportClause;
        if (clause && ts.isNamedExports(clause)) {
          for (const element of clause.elements) {
            need(element, (element.propertyName ?? element.name).text);
          }
        }
      }
    }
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
