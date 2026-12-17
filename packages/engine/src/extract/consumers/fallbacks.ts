import ts from 'typescript6';
import { alwaysLeaves, isFunctionNode, memberAccess, unwrap, walk } from '../core/ast';
import type { References } from '../core/references';
import { factsOf, type Fact } from './presence';

/**
 * Finds reads that the code can do without.
 *
 * `user.fullName ?? user.name` works with a server that sends either field. That is how a rename is
 * rolled out safely, so judging each of the two reads alone would block the correct procedure.
 */

type Path = readonly string[];
export type ValuePaths = ReadonlyMap<ts.Node, readonly Path[]>;

const MAX_USES = 200;

export class FallbackFinder {
  constructor(
    private readonly references: References,
    private readonly values: ValuePaths,
  ) {}

  /**
   * How the code copes without the field read at `at`: the fields it uses instead (none when it
   * only guards against the absence), or undefined when it relies on the field.
   */
  alternativesOf(at: ts.Node, path: Path): Path[] | undefined {
    const found = this.ofRead(at, path);
    if (!found) return undefined;
    const unique = new Map(found.map((p) => [p.join('\u0000'), p]));
    return [...unique.values()];
  }

  private ofRead(at: ts.Node, path: Path): Path[] | undefined {
    const parent = at.parent;
    if (!ts.isBindingElement(parent)) {
      const access = ts.isExpression(parent) ? parent : undefined;
      return access && this.ofValue(access, path, 0);
    }
    const defaults = parent.initializer ? this.readIn([parent.initializer], path) : undefined;
    if (!ts.isIdentifier(parent.name)) return defaults;
    const uses = this.ofUses(parent.name, path, 0);
    return defaults || uses ? [...(defaults ?? []), ...(uses ?? [])] : undefined;
  }

  /** A variable can be absent only when every use of it copes. */
  private ofUses(name: ts.Identifier, path: Path, depth: number): Path[] | undefined {
    const uses = this.references.ofName(name);
    if (uses.length === 0 || uses.length > MAX_USES || depth > 4) return undefined;
    const out: Path[] = [];
    for (const use of uses) {
      const found = this.ofValue(use, path, depth);
      if (!found) return undefined;
      out.push(...found);
    }
    return out;
  }

  /** Climb from one occurrence of the value to the end of its function. */
  private ofValue(value: ts.Expression, path: Path, depth: number): Path[] | undefined {
    const out: Path[] = [];
    let isGuarded = false;
    /** Does `child` still evaluate to the value, or to undefined without it? */
    let isSame = true;
    let child: ts.Node = value;
    for (let parent = child.parent; parent && !isFunctionNode(child); parent = parent.parent) {
      if (ts.isBinaryExpression(parent)) {
        const op = parent.operatorToken.kind;
        const isLeft = parent.left === child;
        if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
          if (isLeft && isSame) {
            isGuarded = true;
            out.push(...this.readIn([parent.right], path));
          } else if (!isLeft) out.push(...this.readIn([parent.left], path));
        } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
          if (isLeft ? isSame : this.isPresent(factsOf(parent.left, true, this.pathsOf), path))
            isGuarded = true;
          if (!isLeft) isSame = false;
        } else isSame = false;
      } else if (ts.isConditionalExpression(parent)) {
        const branches = { yes: [parent.whenTrue], no: [parent.whenFalse] };
        if (this.inBranches(parent.condition, child, branches, path, out)) isGuarded = true;
        if (child === parent.condition) isSame = false;
      } else if (ts.isIfStatement(parent)) {
        const branches = branchesOf(parent);
        if (this.inBranches(parent.expression, child, branches, path, out)) isGuarded = true;
      } else if (ts.isBlock(parent) || ts.isSourceFile(parent)) {
        if (this.afterReturns(parent, child, path, out)) isGuarded = true;
      } else if (ts.isBindingElement(parent) && parent.initializer === child) {
        // `const { name, fullName = name } = user`
        const uses = ts.isIdentifier(parent.name) ? this.references.ofName(parent.name) : [];
        out.push(...this.readIn(uses, path));
      } else if (ts.isVariableDeclaration(parent) && parent.initializer === child && isSame) {
        const uses = ts.isIdentifier(parent.name)
          ? this.ofUses(parent.name, path, depth + 1)
          : undefined;
        if (uses) return [...out, ...uses];
      } else if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
        if (parent.expression !== child) isSame = false;
        else if (isSame && parent.questionDotToken) isGuarded = true;
        else if (!isChained(parent)) isSame = false;
      } else if (ts.isCallExpression(parent)) {
        // `user.fullName?.trim()` is undefined without the field; `format(user.fullName)` may not be.
        if (parent.expression !== child || !isChained(parent)) isSame = false;
      } else if (unwrap(parent as ts.Expression) === parent && !ts.isAwaitExpression(parent))
        isSame = false;
      child = parent;
    }
    return isGuarded || out.length > 0 ? out : undefined;
  }

  /** Handles a value in the condition or in one branch of a decision. Returns whether it is guarded. */
  private inBranches(
    condition: ts.Expression,
    child: ts.Node,
    branches: { yes: readonly ts.Node[]; no: readonly ts.Node[] },
    path: Path,
    out: Path[],
  ): boolean {
    const whenYes = factsOf(condition, true, this.pathsOf);
    const whenNo = factsOf(condition, false, this.pathsOf);
    const isYes =
      child === condition ? this.isPresent(whenYes, path) : branches.yes.includes(child);
    if (child === condition && !isYes && !this.isPresent(whenNo, path)) return false;
    const facts = isYes ? whenYes : whenNo;
    const [here, there] = isYes ? [branches.yes, branches.no] : [branches.no, branches.yes];
    // `user.isActive ? user.name : user.reason` chooses by a value. Only where the other branch
    // uses the tested field, one of the two stands in for the other.
    for (const fact of facts) {
      if (fact.present || isRelated(fact.path, path)) continue;
      if (fact.isExistence || this.isUsedIn(there, fact.path)) out.push(fact.path);
    }
    if (!this.isPresent(facts, path)) return false;
    const isExistence = facts.some((f) => f.isExistence && isRelated(f.path, path));
    if (child !== condition || isExistence || this.isUsedIn(here, path))
      out.push(...this.readIn(there, path));
    return true;
  }

  /** `if (user.fullName) return user.fullName;` decides about the statements after it. */
  private afterReturns(
    block: ts.Block | ts.SourceFile,
    child: ts.Node,
    path: Path,
    out: Path[],
  ): boolean {
    let isGuarded = false;
    for (const statement of block.statements) {
      if (statement === child) break;
      if (!ts.isIfStatement(statement) || !alwaysLeaves(statement.thenStatement)) continue;
      const rest = { yes: [statement.thenStatement], no: [child] };
      if (this.inBranches(statement.expression, child, rest, path, out)) isGuarded = true;
    }
    return isGuarded;
  }

  private isPresent(facts: readonly Fact[], path: Path): boolean {
    return facts.some((f) => f.present && path.every((part, i) => part === f.path[i]));
  }

  /** Is the field, a part of it, or the object that holds it used inside `nodes`? */
  private isUsedIn(nodes: readonly ts.Node[], path: Path): boolean {
    let isUsed = false;
    const visit = (node: ts.Node): boolean => {
      const paths = this.pathsOf(node);
      isUsed ||= paths.some((p) => p.length === 0 || isRelated(p, path));
      return !isUsed && paths.length === 0;
    };
    for (const node of nodes) walk(node, visit);
    return isUsed;
  }

  /** Response fields read inside `nodes`, apart from the one in question. */
  private readIn(nodes: readonly ts.Node[], path: Path): Path[] {
    const out: Path[] = [];
    for (const root of nodes) {
      walk(root, (node) => {
        const paths = this.pathsOf(node).filter((p) => p.length > 0 && !isRelated(p, path));
        out.push(...paths);
        return paths.length === 0;
      });
    }
    return out;
  }

  private readonly pathsOf = (node: ts.Node): readonly Path[] => this.values.get(node) ?? [];
}

/** Is one path the other, or above it? Then neither can stand in for the other. */
function isRelated(a: Path, b: Path): boolean {
  const length = Math.min(a.length, b.length);
  return length > 0 && a.slice(0, length).every((part, i) => part === b[i]);
}

/** Is this link of a chain skipped when an earlier `?.` found nothing? */
const isChained = (node: ts.Node): boolean => ts.isOptionalChain(node);

/** The branches of an `if`; without `else`, the statements that follow a branch that leaves. */
function branchesOf(node: ts.IfStatement): { yes: ts.Node[]; no: ts.Node[] } {
  const yes = [node.thenStatement];
  if (node.elseStatement) return { yes, no: [node.elseStatement] };
  const block = node.parent;
  if (!ts.isBlock(block) || !alwaysLeaves(node.thenStatement)) return { yes, no: [] };
  return { yes, no: block.statements.slice(block.statements.indexOf(node) + 1) };
}

/** Adds a read that was found by type, so that presence tests on its value are understood. */
export function addValue(
  values: Map<ts.Node, readonly Path[]>,
  references: References,
  at: ts.Node,
  path: Path,
): void {
  const add = (node: ts.Node, value: Path) => {
    const list = values.get(node);
    if (!list) values.set(node, [value]);
    else if (!list.some((p) => p.join('\u0000') === value.join('\u0000')))
      values.set(node, [...list, value]);
  };
  const access = memberAccess(at.parent);
  if (access) {
    add(at.parent, path);
    add(unwrap(access.target), path.slice(0, -1));
  } else if (ts.isBindingElement(at.parent) && ts.isIdentifier(at.parent.name)) {
    for (const use of references.ofName(at.parent.name)) add(use, path);
  }
}
