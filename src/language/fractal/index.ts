import {
  LRLanguage,
  LanguageSupport,
  continuedIndent,
  delimitedIndent,
  foldInside,
  foldNodeProp,
  indentNodeProp,
  syntaxTree,
} from "@codemirror/language";
import {
  completeFromList,
  ifNotIn,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { styleTags, tags as t } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import { parser } from "./fractal.grammar";
import { fractalIntelligence } from "./intelligence";
import {
  enumVariantsAfterDot,
  extractVariantsAt,
  inheritedFromFiles,
  isEnum,
  isInternal,
  memberClassAt,
  membersOf,
  parseType,
  projectSymbols,
  signature,
  substituteTypes,
  typeArguments,
  unhandledVariantsAt,
  variantsOf,
  visibleSymbols,
  type SymbolKind,
  type VariantInfo,
} from "./symbols";
import { compilerNameAt, compilerRun, compilerSymbolsField, describeDefinition } from "./compiler-symbols";
import { inlayHints } from "./inlay";
import { formatSpecs, namedArgumentsAt } from "./arguments";
import { libraryHooks, librarySource } from "./std-library";
import type { ProjectSymbol } from "./symbols";
import { linkedNamesExtension } from "../../editor/linked-names";
import { breakpoints } from "../../debug/breakpoints";
import { testGutter } from "./tests";

export { editAllInScope, jumpToDefinition, setOpenDefinition, syntaxDiagnostics } from "./intelligence";
export { setProjectSymbols, substituteTypes, typeArguments } from "./symbols";
export {
  compilerNameAt,
  compilerReferencesIn,
  compilerRun,
  sameName,
  setCompilerSymbols,
  type CompilerDefinition,
  type CompilerSymbols,
} from "./compiler-symbols";

/** Fractal (.frc): https://github.com/SteliosKem/Fractal */
export const fractalLanguage = LRLanguage.define({
  name: "fractal",
  parser: parser.configure({
    props: [
      styleTags({
        "fn let const class enum expects test example inherits operator": t.definitionKeyword,
        "public private virtual override": t.modifier,
        "if else while for in loop match break continue return defer where": t.controlKeyword,
        "and or": t.operatorKeyword,
        "DefineOpen DefineClose ExternalOpen ExternalClose": t.processingInstruction,
        // "/..." styles the keyword inside these nodes too.
        "Decorator/...": t.annotation,
        "PrimitiveType/...": t.standard(t.typeName),
        TypeName: t.typeName,
        ClassName: t.definition(t.typeName),
        UnitName: t.unit,
        "FunctionName MethodName": t.definition(t.function(t.variableName)),
        FieldName: t.definition(t.propertyName),
        EnumName: t.definition(t.typeName),
        TypeParamName: t.definition(t.typeName),
        VariantName: t.definition(t.constant(t.propertyName)),
        "VariableDefinitionName ParamName LoopVariableName BindingName": t.definition(t.variableName),
        "CallExpression/VariableName": t.function(t.variableName),
        "VariantPattern/VariableName": t.constant(t.propertyName),
        VariableName: t.variableName,
        ArgumentName: t.propertyName,
        "OperatorSymbol/...": t.definition(t.function(t.variableName)),
        PropertyName: t.propertyName,
        "This/... Super/...": t.self,
        "Boolean/...": t.bool,
        "Null/...": t.null,
        Number: t.number,
        String: t.string,
        "InterpolatedString StringText": t.string,
        StringEscape: t.escape,
        "Interpolation/}": t.special(t.brace),
        InterpolationOpen: t.special(t.brace),
        "FormatSpec!": t.special(t.string),
        Character: t.character,
        LineComment: t.lineComment,
        BlockComment: t.blockComment,
        "DerefOp/... AddressOp/...": t.derefOperator,
        ArithOp: t.arithmeticOperator,
        LogicOp: t.logicOperator,
        BitOp: t.bitwiseOperator,
        CompareOp: t.compareOperator,
        "RangeOp/...": t.operator,
        "?": t.controlOperator,
        AssignOp: t.updateOperator,
        "=>": t.controlOperator,
        ". ->": t.derefOperator,
        "( )": t.paren,
        "[ ]": t.squareBracket,
        "{ }": t.brace,
        ", ;": t.separator,
        ":": t.punctuation,
      }),
      indentNodeProp.add({
        "Block ClassBody ObjectFields EnumBody MatchBody": delimitedIndent({ closing: "}" }),
        "ParamList ArgList ParenthesizedExpression": delimitedIndent({ closing: ")" }),
        ArrayExpression: delimitedIndent({ closing: "]" }),
        // A body on the next line (`if x =>⏎ stmt`) is indented; `{` and `else` aren't.
        "IfStatement WhileStatement ForStatement LoopStatement DeferStatement FunctionDefinition": continuedIndent({
          except: /^\s*(\{|else\b)/,
        }),
        // Definitions sit at the left margin inside <define> … <!define>.
        "DefineBlock ExternalBlock": (cx) => cx.baseIndent,
      }),
      foldNodeProp.add({
        "Block ClassBody ParamList ArgList ArrayExpression ObjectFields EnumBody MatchBody": foldInside,
        BlockComment: (node) => ({ from: node.from + 2, to: node.to - 2 }),
        "DefineBlock ExternalBlock": foldDefineBlock,
      }),
    ],
  }),
  languageData: {
    commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
    closeBrackets: { brackets: ["(", "[", "{", '"', "'"] },
    indentOnInput: /^\s*(\}|\]|\)|else\b|<!define>|<!external>)$/,
  },
});

/** Fold a `<define>` block down to its markers. */
function foldDefineBlock(node: SyntaxNode) {
  const open = node.firstChild;
  const close = node.lastChild;
  if (!open || !close || !/^(Define|External)Open$/.test(open.name) || !/^(Define|External)Close$/.test(close.name)) return null;
  if (open.to >= close.from) return null;
  return { from: open.to, to: close.from - 1 };
}

// ---------- Completion ----------

const keywords: Completion[] = [
  ..."fn let const class enum public private return if else while for loop match break continue and or expects inherits virtual override".split(" ").map(
    (label) => ({ label, type: "keyword" }),
  ),
  ..."true false null this super".split(" ").map((label) => ({ label, type: "constant" })),
  ..."i8 i16 i32 i64 u8 u16 u32 u64 f32 f64 bool str".split(" ").map((label) => ({ label, type: "type" })),
];

/** Templates; `${name}` fields are filled in with Tab. */
export const snippets: Completion[] = [
  snippetCompletion("<define>\n${}\n<!define>", { label: "define", detail: "definitions block", type: "keyword" }),
  snippetCompletion("fn ${name}(${params}): ${i32} {\n\t${}\n}", { label: "fn", detail: "function", type: "keyword" }),
  snippetCompletion("test \"${name}\" {\n\t${}\n}", { label: "test", detail: "test (Product › Test)", type: "keyword" }),
  snippetCompletion("<external>\nfn ${name}(${params}): ${i32};\n<!external>", {
    label: "external",
    detail: "C declarations block",
    type: "keyword",
  }),
  snippetCompletion("expects(${params}): ${i32};", {
    label: "expects",
    detail: "this file's parameters",
    type: "keyword",
  }),
  snippetCompletion("let ${name}: ${i32} = ${value};", { label: "let", detail: "variable", type: "keyword" }),
  snippetCompletion("const ${NAME}: ${i32} = ${value};", { label: "const", detail: "constant", type: "keyword" }),
  snippetCompletion("if ${condition} => {\n\t${}\n}", { label: "if", detail: "block", type: "keyword" }),
  snippetCompletion("if ${condition} => {\n\t${}\n} else {\n\t\n}", {
    label: "ifelse",
    detail: "if / else",
    type: "keyword",
  }),
  snippetCompletion("while ${condition} => {\n\t${}\n}", { label: "while", detail: "loop", type: "keyword" }),
  snippetCompletion("for ${i} in 0..${n} => {\n\t${}\n}", { label: "for", detail: "count from 0", type: "keyword" }),
  snippetCompletion("for ${value} in ${values} => {\n\t${}\n}", { label: "for in", detail: "each element", type: "keyword" }),
  snippetCompletion("for ${i}, ${value} in ${values} => {\n\t${}\n}", { label: "for index in", detail: "each index and element", type: "keyword" }),
  snippetCompletion("defer ${statement};", { label: "defer", detail: "run when the block ends", type: "keyword" }),
  snippetCompletion("where ${condition}", { label: "where", detail: "a parameter's condition", type: "keyword", boost: -1 }),
  snippetCompletion("fn(${x}) => ${value}", { label: "fn =>", detail: "function value", type: "keyword" }),
  snippetCompletion("example ${call} == ${value};", { label: "example", detail: "checked by Product › Test", type: "keyword" }),
  snippetCompletion("public operator ${+}(other: ${Type}): ${Type} {\n\t${}\n}", { label: "operator", detail: "what + (or another) does", type: "keyword" }),
  snippetCompletion("loop {\n\t${}\n}", { label: "loop", detail: "infinite loop", type: "keyword" }),
  snippetCompletion("match ${value} {\n\t${arm} => ${};\n\telse => ;\n}", { label: "match", detail: "match arms", type: "keyword" }),
  snippetCompletion("enum ${Name} { ${First}, ${Second} }", { label: "enum", detail: "definition", type: "keyword" }),
  snippetCompletion("public init(${params}) {\n\t${}\n}", { label: "init", detail: "constructor: runs on Class(…)", type: "keyword" }),
  snippetCompletion("public destroy() {\n\t${}\n}", { label: "destroy", detail: "destructor: runs at the end of the scope", type: "keyword" }),
  snippetCompletion("class ${Name} inherits ${Parent} {\n\t${}\n}", {
    label: "class inherits",
    detail: "definition with a parent",
    type: "keyword",
  }),
  snippetCompletion("class ${Name} {\n\tpublic ${field}: ${i32};\n}", {
    label: "class",
    detail: "definition",
    type: "keyword",
  }),
];

const completionType: Record<SymbolKind, string> = {
  function: "function",
  method: "function",
  class: "class",
  variable: "variable",
  constant: "variable",
  parameter: "variable",
  field: "property",
  enum: "enum",
  enumerator: "enum",
  typeParameter: "type",
};

/** Names visible at the cursor (locals, parameters, globals), innermost first. */
function visibleNames(context: CompletionContext): Completion[] {
  const seen = new Set<string>();
  const options: Completion[] = [];
  for (const symbol of visibleSymbols(context.state, context.pos)) {
    if (seen.has(symbol.name)) continue; // shadowed
    seen.add(symbol.name);
    options.push({
      label: symbol.name,
      type: completionType[symbol.kind],
      detail: signature(context.state, symbol),
      // Locals and parameters first, then functions, then the rest.
      boost: symbol.kind === "parameter" || symbol.kind === "variable" ? 2 : symbol.kind === "function" ? 1 : 0,
    });
  }
  // Members inherited from classes in other files.
  for (const m of inheritedFromFiles(context.state, context.pos)) {
    if (seen.has(m.name)) continue;
    seen.add(m.name);
    options.push({ label: m.name, type: completionType[m.kind], detail: m.detail, info: m.external?.doc || undefined });
  }
  // Definitions in the project's other files (visible without imports),
  // then the standard library's.
  const own = projectSymbols().filter((s) => !s.library);
  const library = projectSymbols().filter((s) => s.library);
  for (const symbol of [...own, ...library]) {
    if (symbol.container !== null || symbol.fileLocal || isInternal(symbol) || seen.has(symbol.name)) continue;
    seen.add(symbol.name);
    const info = [symbol.doc, symbol.package && librarySource(symbol)].filter(Boolean).join("\n\n");
    options.push(symbol.library ? libraryCompletion(symbol) : { label: symbol.name, type: completionType[symbol.kind], detail: symbol.detail, info: info || undefined, boost: -1 });
  }
  // The rest the compiler knows: the standard library (println, StringBuilder…) and C functions.
  const LIBRARY_KINDS: Record<string, string> = { function: "function", class: "class", enum: "enum", constant: "variable", global: "variable" };
  for (const d of compilerRun(context.state).run?.definitions ?? []) {
    const type = LIBRARY_KINDS[d.kind];
    if (!type || d.container || seen.has(d.name) || d.name.includes(".")) continue;
    seen.add(d.name);
    options.push({ label: d.name, type, detail: describeDefinition(d), info: d.doc, boost: -2 });
  }
  return options;
}

/**
 * A completion for a library definition. Where the file isn't built with
 * the library, it says so, and choosing it asks to add the library.
 */
function libraryCompletion(symbol: ProjectSymbol): Completion {
  const active = libraryHooks().active();
  const info = [symbol.doc, librarySource(symbol)].filter(Boolean).join("\n\n");
  return {
    label: symbol.name,
    type: completionType[symbol.kind],
    detail: active ? symbol.detail : `${symbol.detail} · standard library`,
    info,
    boost: -2,
    apply: active
      ? undefined
      : (view, completion, from, to) => {
          view.dispatch({ changes: { from, to, insert: completion.label }, selection: { anchor: from + completion.label.length } });
          libraryHooks().used(symbol.name);
        },
  };
}

/** The type written for the name before `.` / `->` (compiler's, else its declaration's), e.g. `List<i64>`. */
function objectTypeText(context: CompletionContext): string | null {
  const m = /(\.|->)[A-Za-z0-9_]*$/.exec(context.state.sliceDoc(Math.max(0, context.pos - 200), context.pos));
  if (!m) return null;
  const opStart = context.pos - m[0].length;
  const name = compilerNameAt(context.state, opStart);
  if (name?.type && name.to === opStart) return name.type.replace(/^\((.*)\)$/, "$1");
  const word = /[A-Za-z_]\w*$/.exec(context.state.sliceDoc(Math.max(0, opStart - 100), opStart));
  if (!word) return null;
  const symbol = visibleSymbols(context.state, opStart).find((s) => s.name === word[0]);
  const declared = symbol?.node.getChild("GenericType") ?? symbol?.node.getChild("PointerType")?.getChild("GenericType");
  return declared ? context.state.sliceDoc(declared.from, declared.to) : null;
}

/**
 * The class after `name.` / `name->` from the compiler's type of `name`
 * (from the last check), when it knows it.
 */
function compilerMemberClass(context: CompletionContext): { className: string; insideClass: string | null } | null {
  const m = /(\.|->)[A-Za-z0-9_]*$/.exec(context.state.sliceDoc(Math.max(0, context.pos - 200), context.pos));
  if (!m) return null;
  const opStart = context.pos - m[0].length;
  const name = compilerNameAt(context.state, opStart);
  if (!name?.type || name.to !== opStart) return null;
  const type = parseType(name.type);
  const arrow = m[1] === "->";
  const cls = arrow ? (type?.kind === "pointer" && type.to.kind === "class" ? type.to.name : null) : type?.kind === "class" ? type.name : null;
  if (!cls) return null;
  // Inside a method of that class, private members are usable too.
  const inside = memberClassAt(context.state, context.pos)?.insideClass ?? enclosingClassName(context);
  return { className: cls, insideClass: inside };
}

/** The class whose body the cursor is in, if any. */
function enclosingClassName(context: CompletionContext): string | null {
  for (let n: SyntaxNode | null = syntaxTree(context.state).resolveInner(context.pos, -1); n; n = n.parent) {
    if (n.name === "ClassDefinition") {
      const name = n.getChild("ClassName");
      return name ? context.state.sliceDoc(name.from, name.to) : null;
    }
  }
  return null;
}

/** Completions for an enum's variants. */
function variantOptions(variants: VariantInfo[], boost = 0): Completion[] {
  return variants.map((v) => ({ label: v.name, type: "enum", detail: v.detail, boost }));
}

/**
 * After `.` or `->`: the members of the object's class when the syntax tells
 * which class it is (private ones only inside that class), otherwise every
 * member of every class in this file and the project.
 */
function memberNames(context: CompletionContext, from: number): CompletionResult {
  // `Color.`: the enum's variants.
  const variants = enumVariantsAfterDot(context.state, context.pos);
  if (variants) return { from, options: variantOptions(variants), validFor: /^[A-Za-z0-9_]*$/ };
  const seen = new Map<string, Completion>();
  const add = (label: string, kind: "field" | "method", detail: string, info?: string) => {
    if (!seen.has(label)) seen.set(label, { label, type: kind === "method" ? "method" : "property", detail, ...(info ? { info } : {}) });
  };
  const target = compilerMemberClass(context) ?? memberClassAt(context.state, context.pos);
  // A value of an enum whose variants carry values: `x.extract(Variant)`.
  if (target && isEnum(context.state, target.className)) {
    if (variantsOf(context.state, target.className).some((v) => v.carries)) add("extract", "method", "extract(Variant): the value it carries");
    return { from, options: [...seen.values()], validFor: /^[A-Za-z0-9_]*$/ };
  }
  if (target) {
    // A generic class's members with its type arguments filled in (`List<i64>`: push(value: i64)).
    const owner = projectSymbols().find((s) => s.kind === "class" && s.name === target.className && s.typeParams);
    const args = owner ? typeArguments(objectTypeText(context) ?? "") : [];
    for (const m of membersOf(context.state, target.className)) {
      if (m.private && target.insideClass !== m.className) continue;
      if (m.name.startsWith("operator")) continue; // used as `a + b`, `a[i]`
      add(m.name, m.kind, substituteTypes(m.detail, owner?.typeParams ?? [], args), m.external?.doc);
    }
  } else {
    syntaxTree(context.state).iterate({
      enter: (node) => {
        if (node.name !== "FieldDefinition" && node.name !== "MethodDefinition") return;
        const name = node.node.getChild(node.name === "FieldDefinition" ? "FieldName" : "MethodName");
        if (!name || name.firstChild) return; // `operator +` isn't called by name
        const text = context.state.sliceDoc(node.node.parent!.from, node.to).replace(/\s+/g, " ");
        add(context.state.sliceDoc(name.from, name.to), node.name === "FieldDefinition" ? "field" : "method", text.replace(/\s*(\{.*|;)$/, ""));
      },
    });
    for (const s of projectSymbols()) {
      if (s.container !== null && (s.kind === "field" || s.kind === "method")) add(s.name, s.kind, s.detail);
    }
  }
  return { from, options: [...seen.values()], validFor: /^[A-Za-z0-9_]*$/ };
}

const NOT_IN_TEXT = ["String", "StringText", "StringEscape", "FormatSpec", "Character", "LineComment", "BlockComment"];
const staticCompletions = completeFromList([...snippets, ...keywords]);

/** Keywords and snippets, but not right after `.` / `->`. */
function completeStatic(context: CompletionContext) {
  if (context.matchBefore(/(?:\.|->)[A-Za-z0-9_]*$/)) return null;
  if (extractVariantsAt(context.state, context.pos)) return null; // only variants go in extract( )
  return staticCompletions(context);
}

function completeNames(context: CompletionContext): CompletionResult | null {
  // `x.extract(`: the variants that carry a value.
  const extract = extractVariantsAt(context.state, context.pos);
  if (extract) {
    const word = context.matchBefore(/[A-Za-z0-9_]*$/)!;
    return { from: word.from, options: variantOptions(extract), validFor: /^[A-Za-z0-9_]*$/ };
  }
  const member = context.matchBefore(/(?:\.|->)[A-Za-z0-9_]*$/);
  if (member) return memberNames(context, member.from + (member.text.startsWith("->") ? 2 : 1));
  // With nothing typed yet, only when asked (Ctrl-Space).
  const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/) ?? (context.explicit ? { from: context.pos, to: context.pos } : null);
  if (!word || (word.from === word.to && !context.explicit)) return null;
  // At the start of a match arm: the matched enum's variants not handled yet, first.
  const unhandled = unhandledVariantsAt(context.state, context.pos);
  const options = visibleNames(context);
  // In a call: the parameters that can be given by name.
  for (const p of namedArgumentsAt(context.state, context.pos)) {
    options.push({ label: `${p.name}:`, type: "property", detail: p.detail, apply: `${p.name}: `, boost: 1 });
  }
  if (unhandled) options.unshift(...variantOptions(unhandled, 3));
  return { from: word.from, options, validFor: /^[A-Za-z0-9_]*$/ };
}

export function fractal() {
  return new LanguageSupport(fractalLanguage, [
    fractalLanguage.data.of({ autocomplete: ifNotIn(NOT_IN_TEXT, completeStatic) }),
    fractalLanguage.data.of({ autocomplete: ifNotIn(NOT_IN_TEXT, completeNames) }),
    fractalLanguage.data.of({ autocomplete: formatSpecs }),
    fractalIntelligence(),
    compilerSymbolsField,
    linkedNamesExtension(),
    breakpoints(),
    testGutter(),
    inlayHints(),
  ]);
}
