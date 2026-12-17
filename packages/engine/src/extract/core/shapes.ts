import ts from 'typescript6';
import type { Shape, ShapeProperty, SourceLocation } from '@bifrost/shared';
import type { AnalysisProgram } from './program';
import { arrayOf, EMPTY_LIST, objectShape, UNKNOWN, unionOf } from './shapeOps';

/**
 * Converts a TypeScript type into the shape of its JSON serialisation.
 *
 * The rules follow JSON.stringify: functions, symbols and `undefined` members disappear, a Date is
 * a string, `toJSON` decides where it exists, and getters of class instances are not serialised.
 * Whatever cannot be described exactly becomes `unknown`: an honest gap
 * is useful, a wrong field list would produce false failures.
 */

const MAX_DEPTH = 10;
const MAX_NODES = 1500;
const MAX_PROPERTIES = 400;
const MAX_LITERALS = 200;

/** Library classes with a primitive JSON form. Map, Set, Promise and the rest are left unknown. */
const LIBRARY_SHAPES: ReadonlyMap<string, Shape> = new Map([
  ['Date', { kind: 'string' }],
  ['URL', { kind: 'string' }],
  ['String', { kind: 'string' }],
  ['Number', { kind: 'number' }],
  ['Boolean', { kind: 'boolean' }],
]);

interface Walk {
  nodes: number;
  ancestors: ts.Type[];
  onFile: ((file: string) => void) | undefined;
}

export class ShapeBuilder {
  private readonly checker: ts.TypeChecker;

  constructor(private readonly program: AnalysisProgram) {
    this.checker = program.checker;
  }

  /**
   * Shape of a value of this type, or undefined when it has no JSON representation.
   * `onFile` receives every repository file whose declarations were used.
   */
  fromType(type: ts.Type, onFile?: (file: string) => void): Shape | undefined {
    return this.convert(type, { nodes: 0, ancestors: [], onFile });
  }

  /** Name of the interface, class or alias that declares a type, ignoring library types. */
  declaredName(type: ts.Type): string | undefined {
    const symbol = type.aliasSymbol ?? type.getSymbol();
    if (!symbol || symbol.name.startsWith('__') || !symbol.declarations?.length) return undefined;
    if (symbol.declarations.some((d) => this.program.isLibNode(d))) return undefined;
    const named = symbol.declarations.some(
      (d) => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d) || ts.isClassLike(d),
    );
    return named ? symbol.name : undefined;
  }

  private convert(type: ts.Type, walk: Walk): Shape | undefined {
    if (++walk.nodes > MAX_NODES) return UNKNOWN;
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return UNKNOWN;
    if (
      flags &
      (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never | ts.TypeFlags.ESSymbolLike)
    ) {
      return undefined;
    }
    if (flags & ts.TypeFlags.Null) return { kind: 'null' };
    if (type.isUnion()) return this.union(type, walk);
    if (type.isStringLiteral() || type.isNumberLiteral())
      return { kind: 'literal', literal: type.value };
    if (flags & ts.TypeFlags.BooleanLiteral) {
      return { kind: 'literal', literal: this.checker.typeToString(type) === 'true' };
    }
    if (flags & (ts.TypeFlags.StringLike | ts.TypeFlags.Index)) return { kind: 'string' };
    if (flags & ts.TypeFlags.NumberLike) return { kind: 'number' };
    if (flags & ts.TypeFlags.BooleanLike) return { kind: 'boolean' };
    if (type.isIntersection()) {
      // Branded primitives such as `string & { __brand: "UserId" }` serialise as the primitive.
      const primitive = type.types.find(
        (t) =>
          t.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike),
      );
      return primitive ? this.convert(primitive, walk) : this.object(type, walk);
    }
    if (flags & ts.TypeFlags.Object) return this.object(type, walk);
    // Type parameters, unresolved conditional types, bigint (throws in JSON) and `object`.
    return UNKNOWN;
  }

  private union(type: ts.UnionType, walk: Walk): Shape | undefined {
    if (type.types.length > MAX_LITERALS) {
      // A generated enum: its base type says all that a reader can rely on.
      const base = this.checker.getBaseTypeOfLiteralType(type);
      if (base !== type) return this.convert(base, walk);
    }
    const options: Shape[] = [];
    for (const member of type.types) {
      const shape = this.convert(member, walk);
      if (shape) options.push(shape);
      if (shape?.kind === 'unknown') return UNKNOWN;
    }
    const union = unionOf(options);
    const name = this.declaredName(type);
    this.visitDeclarations(type.aliasSymbol, walk);
    return union?.kind === 'union' && name ? { ...union, typeName: name } : union;
  }

  private object(type: ts.Type, walk: Walk): Shape | undefined {
    const isList = this.checker.isArrayType(type) || this.checker.isTupleType(type);
    const library = isList ? undefined : this.libraryName(type);
    if (library) return LIBRARY_SHAPES.get(library) ?? UNKNOWN;
    if (walk.ancestors.includes(type) || walk.ancestors.length >= MAX_DEPTH) {
      const typeName = this.declaredName(type);
      return typeName ? { kind: 'unknown', typeName } : UNKNOWN;
    }
    if (isList) {
      const members = this.checker.getTypeArguments(type as ts.TypeReference);
      if (members.every((m) => m.flags & ts.TypeFlags.Never)) return EMPTY_LIST;
      // JSON.stringify writes null for array members that have no JSON representation.
      const shapes = members.map((m) => this.nested(m, type, walk) ?? ({ kind: 'null' } as Shape));
      return arrayOf(unionOf(shapes) ?? UNKNOWN, 1);
    }
    const custom = type.getProperty('toJSON');
    const toJson = custom && this.checker.getTypeOfSymbol(custom).getCallSignatures()[0];
    if (toJson) return this.nested(this.checker.getReturnTypeOfSignature(toJson), type, walk);
    const isCallable =
      type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0;
    if (isCallable) return undefined;
    // An index signature means "and any other key": the field list would be incomplete.
    if (this.checker.getIndexInfosOfType(type).length > 0) return UNKNOWN;

    const properties = this.checker.getPropertiesOfType(type);
    if (properties.length > MAX_PROPERTIES) return UNKNOWN;
    if (properties.length === 0 && !isEmptyLiteral(type)) return UNKNOWN; // `{}` as a type: anything
    this.visitDeclarations(type.aliasSymbol, walk);
    this.visitDeclarations(type.getSymbol(), walk);

    const entries: Array<[string, ShapeProperty]> = [];
    for (const property of properties) {
      if (!isSerialised(property)) continue;
      const propertyType = this.checker.getTypeOfSymbol(property);
      const shape = this.nested(propertyType, type, walk);
      if (!shape) continue;
      const optional =
        (property.flags & ts.SymbolFlags.Optional) !== 0 || admitsUndefined(propertyType);
      const location = this.locationOf(property, walk);
      entries.push([property.name, { shape, optional, ...(location ? { location } : {}) }]);
    }
    const typeName = this.declaredName(type);
    return { ...objectShape(entries), ...(typeName ? { typeName } : {}) };
  }

  private nested(type: ts.Type, parent: ts.Type, walk: Walk): Shape | undefined {
    walk.ancestors.push(parent);
    try {
      return this.convert(type, walk);
    } finally {
      walk.ancestors.pop();
    }
  }

  private libraryName(type: ts.Type): string | undefined {
    const symbol = type.getSymbol();
    const declaration = symbol?.declarations?.[0];
    if (!symbol || !declaration || !this.program.isLibNode(declaration)) return undefined;
    return symbol.name.startsWith('__') ? undefined : symbol.name;
  }

  private visitDeclarations(symbol: ts.Symbol | undefined, walk: Walk): void {
    if (!walk.onFile) return;
    for (const declaration of symbol?.declarations ?? []) {
      const file = this.program.fileOf(declaration);
      if (file !== undefined) walk.onFile(file);
    }
  }

  private locationOf(property: ts.Symbol, walk: Walk): SourceLocation | undefined {
    const declaration = property.declarations?.find((d) => this.program.fileOf(d) !== undefined);
    if (!declaration) return undefined;
    walk.onFile?.(this.program.fileOf(declaration)!);
    return this.program.locate(declaration);
  }
}

function admitsUndefined(type: ts.Type): boolean {
  const undefinedish = ts.TypeFlags.Undefined | ts.TypeFlags.Void;
  return type.isUnion()
    ? type.types.some((t) => t.flags & undefinedish)
    : (type.flags & undefinedish) !== 0;
}

/** `{}` written as a value really is empty; `{}` written as a type means "any non-null value". */
function isEmptyLiteral(type: ts.Type): boolean {
  const objectFlags = (type as ts.ObjectType).objectFlags ?? 0;
  if (objectFlags & ts.ObjectFlags.ObjectLiteral) return true;
  const declaration = type.getSymbol()?.declarations?.[0];
  return declaration !== undefined && ts.isClassLike(declaration);
}

function isSerialised(property: ts.Symbol): boolean {
  if (property.flags & (ts.SymbolFlags.Method | ts.SymbolFlags.Prototype)) return false;
  if (property.name.startsWith('__@')) return false; // keyed by a symbol
  const declaration = property.declarations?.[0] as ts.NamedDeclaration | undefined;
  if (declaration?.name && ts.isPrivateIdentifier(declaration.name)) return false;
  // Accessors of a class live on the prototype, which JSON.stringify does not visit.
  return !(declaration && ts.isAccessor(declaration) && ts.isClassLike(declaration.parent));
}
