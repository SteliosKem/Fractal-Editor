import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/** What Quick Help says about a keyword. The compiler's language server has the same ones (Fractal/Lsp/Keywords.cpp): change both together. */
export interface KeywordHelp {
  /** What kind of word it is, e.g. "Loop". */
  title: string;
  /** What it does, in a sentence or two. */
  what: string;
  /** How it works: the rules worth knowing when using it. */
  how: string;
  /** A short example (compiled by the tests); none for words the language doesn't use yet. */
  example?: string;
}

const integer = (bits: number, signed: boolean, range: string, how: string, example: string): KeywordHelp => ({
  title: "Type",
  what: `A ${bits}-bit ${signed ? "signed" : "unsigned"} integer: ${range}.`,
  how,
  example,
});

const SMALL = "Takes less memory in arrays and fields, but arithmetic and comparisons are done in i32. Storing a result back keeps only the low bits, so it can wrap around.";
const UNSIGNED = "It can't be negative: 0 - 1 wraps around to the largest value, so n >= 0 is always true. Mixed with a signed number of the same size, both are treated as unsigned.";
const reserved = (instead: string): KeywordHelp => ({
  title: "Reserved word",
  what: "Reserved by the language, but it doesn't do anything yet.",
  how: `It can't be used as a name. ${instead}`,
});

const HELP: Record<string, KeywordHelp> = {
  // Blocks of a file
  "<define>": {
    title: "Definitions block",
    what: "Holds the file's definitions: functions, classes, enums, globals and tests.",
    how: "Ends with <!define>. Code outside it is what runs. In a project, every file can use the definitions of every other file, without imports.",
    example: "<define>\nfn twice(n: i32): i32 { return n * 2; }\n<!define>\nlet x = twice(4);",
  },
  "<external>": {
    title: "C declarations block",
    what: "Declares functions that are defined elsewhere, such as in the C library.",
    how: "Ends with <!external>. Functions end with ; instead of a body, and everything in it is already @external. The linker finds the real function by its name.",
    example: "<external>\nfn labs(n: i32): i32;\n<!external>\nlet size = labs(-5);   // 5",
  },
  expects: {
    title: "File parameters",
    what: "Gives the code of a file its parameters and return type, so other files can call it like a function.",
    how: "The function is named after the file: square.frc is called as square(7). It comes before the file's code, once per file, and not in the main file. Without it, the file's code takes and returns nothing.",
    example: "expects(x: i32): i32;\nreturn x * x;",
  },

  // Definitions
  let: {
    title: "Variable",
    what: "Makes a variable whose value can change.",
    how: "The type can be left out when there is an initial value. A local lasts until its block ends, and has no defined value until it's given one. A global (in <define>) starts at zero, or at a constant.",
    example: "let count: i64 = 0;\nlet name = \"Ada\";\ncount += 1;",
  },
  const: {
    title: "Constant",
    what: "Makes a variable that can't be assigned to again.",
    how: "It needs an initial value where it's defined. Assigning to it later is an error when compiling.",
    example: "const LIMIT: i32 = 100;",
  },
  fn: {
    title: "Function",
    what: "Defines a function: code with a name that can be called with arguments.",
    how: "The type after the parameters is what it returns; without one it returns nothing. With one, every path must return a value. Functions can be used before they are defined. Arguments can be given by name, and parameters can have defaults. Without a name, fn(x) => x * 2 is a function value. Methods in a class are written without fn.",
    example: "fn add(a: i32, b: i32): i32 {\n    return a + b;\n}",
  },
  where: {
    title: "Condition",
    what: "Gives a condition a function's parameter must meet.",
    how: "A call that surely breaks it is an error when compiling. Others are checked when they run: breaking it ends the program with a message and exit code 103.",
    example: "fn half(n: i32 where n > 0): i32 { return n / 2; }",
  },
  class: {
    title: "Class",
    what: "Defines a type made of fields, with methods that work on them.",
    how: "Each member starts with public or private. Objects are values: assigning or passing one copies it, so use a pointer (Point) to share it. init() runs when an object is made and destroy() when it goes out of scope.",
    example: "class Point {\n    public x: i32 = 0;\n    public y: i32 = 0;\n    public sum(): i32 { return x + y; }\n}",
  },
  enum: {
    title: "Enum",
    what: "Defines a type that is always one of a list of named values.",
    how: "Values count up from 0 unless given with = n, and are written Color.Red. A value can also carry data, like Text(str): match finds which one it is, and extract reads the data.",
    example: "enum Color { Red, Green, Blue }\nenum Item { Number(i32), Text(str), Empty }",
  },
  test: {
    title: "Test",
    what: "Defines a test, run by Product › Test or Fractal test.",
    how: "It passes if it finishes, and fails if a check like assert stops it or it crashes. Each test runs in its own process, so globals start fresh. Normal builds leave tests out. It's a keyword only before a name in quotes.",
    example: "test \"adds\" {\n    assert(1 + 1 == 2, \"1 + 1 should be 2\");\n}",
  },
  example: {
    title: "Example",
    what: "States something that should be true, checked by Fractal test.",
    how: "Written in <define>, usually next to the function it's about. When it's a comparison, a failure shows the value it got. Normal builds check its types but leave it out of the program.",
    example: "fn square(x: i32): i32 { return x * x; }\nexample square(3) == 9;",
  },
  external: {
    title: "Decorator",
    what: "Says that a function is defined elsewhere, such as in the C library.",
    how: "Written @external before a function that ends with ; instead of a body. The linker finds the real function by its name. An <external> block does the same for many functions.",
    example: "@external\nfn labs(n: i32): i32;",
  },
  internal: {
    title: "Decorator",
    what: "Marks a definition as meant only for the file it's in.",
    how: "Written @internal before the definition. Using it from another file is an error. Its name is still taken, so no other file can define the same one.",
    example: "@internal\nfn helper(): i32 { return 0; }",
  },

  // Classes
  public: {
    title: "Member access",
    what: "Makes a field or method usable from anywhere.",
    how: "Every member of a class starts with public or private.",
    example: "class Counter {\n    public step: i64 = 1;\n}",
  },
  private: {
    title: "Member access",
    what: "Makes a field or method usable only inside the methods of its own class.",
    how: "Classes that inherit it can't use it either, except through the parent's own methods. A private init() lets only the class itself make objects.",
    example: "class Counter {\n    private count: i64 = 0;\n    public get(): i64 { return count; }\n}",
  },
  this: {
    title: "Current object",
    what: "Inside a method, a pointer to the object the method was called on.",
    how: "Members are reached with ->. It can usually be left out: count means this->count, unless a parameter or local has the same name. It can't be assigned to.",
    example: "class Counter {\n    private count: i64 = 0;\n    public set(count: i64) { this->count = count; }\n}",
  },
  operator: {
    title: "Operator method",
    what: "Defines what an operator does with objects of a class.",
    how: "Written in a class, after public or private. Works for + - * / % & | ^ << >> == != < <= > >=, for ! ~ and - without a parameter, and for [] and []= to use a[i].",
    example: "class Vec {\n    public x: i32 = 0;\n    public operator +(other: Vec): Vec { return Vec { x: x + other.x }; }\n}",
  },
  inherits: {
    title: "Inheritance",
    what: "Gives a class all the fields and methods of another class.",
    how: "A class has one parent at most. A pointer to the child can be used where a pointer to the parent is expected. The parent's private members stay out of reach, and only its virtual methods can be replaced.",
    example: "class Animal { public legs: i32 = 4; }\nclass Dog inherits Animal { public age: i32 = 0; }",
  },
  virtual: {
    title: "Replaceable method",
    what: "Lets classes that inherit this method replace it with override.",
    how: "Called through a pointer, the version of the object's own class runs, found while the program runs. It adds a hidden 8-byte pointer to each object. init() and destroy() can't be virtual.",
    example: "class Shape {\n    public virtual area(): i64 { return 0; }\n}",
  },
  override: {
    title: "Replacing method",
    what: "Replaces a virtual method inherited from the parent class.",
    how: "It must have the same parameters, return type and access as the method it replaces. It stays virtual, so children can replace it again. super calls the version it replaced.",
    example: "class Shape { public virtual area(): i64 { return 0; } }\nclass Square inherits Shape {\n    public side: i64 = 1;\n    public override area(): i64 { return side * side; }\n}",
  },
  super: {
    title: "Parent class",
    what: "Inside a method, calls the parent class's version of a method on the same object.",
    how: "It reaches methods only, not fields. super.init(…) must be the first statement of the child's init(), and is added for you when the parent's init() takes no arguments. The parent's destroy() always runs by itself.",
    example: "class Shape { public virtual sides(): i32 { return 1; } }\nclass Star inherits Shape {\n    public override sides(): i32 { return super.sides() + 9; }\n}",
  },

  // Statements
  if: {
    title: "Condition",
    what: "Runs a statement only when a condition is true.",
    how: "Write => between the condition and the statement. The condition is a bool, an integer or a pointer; anything but zero is true. Use { } for several statements, and else for the other case.",
    example: "if n > 0 => {\n    n = n - 1;\n} else n = 10;",
  },
  else: {
    title: "Otherwise",
    what: "Runs when the if before it was false, or when no other arm of a match is equal.",
    how: "After an if it belongs to the nearest one, and else if chains several conditions. In a match it's the last arm, written else =>.",
    example: "if n < 0 => n = 0;\nelse if n > 9 => n = 9;\nelse n = n + 1;",
  },
  while: {
    title: "Loop",
    what: "Repeats a statement for as long as a condition is true.",
    how: "The condition is checked before every round, so the statement may never run. Write => after the condition. break leaves the loop and continue goes to the next check.",
    example: "let i = 0;\nwhile i < 10 => {\n    i += 1;\n}",
  },
  loop: {
    title: "Endless loop",
    what: "Repeats a statement until something leaves it.",
    how: "It has no condition: use break to leave the loop, or return to leave the function.",
    example: "let i = 0;\nloop {\n    i += 1;\n    if i == 10 => break;\n}",
  },
  for: {
    title: "Loop",
    what: "Repeats its body for each number in a range or each element of something.",
    how: "0..n stops before n, and 0..=n includes it. Over an array, a slice, a string or an object with size() and operator [], a name before the variable is the index. The variable is a copy, and can't be assigned to.",
    example: "for i in 0..10 => println($\"{i}\");\nfor i, name in names => println($\"{i}: {name}\");",
  },
  in: {
    title: "Loop",
    what: "Comes between a for loop's variable and what it goes over.",
    how: "It's a keyword only there, so it can still be used as a name.",
    example: "for i in 0..10 => println($\"{i}\");",
  },
  break: {
    title: "Leave the loop",
    what: "Ends the innermost while, for or loop; the code after it runs next.",
    how: "Objects made inside the loop are destroyed on the way out. In a match arm it still ends the loop around the match: arms never need a break.",
    example: "loop {\n    n += 1;\n    if n > 100 => break;\n}",
  },
  continue: {
    title: "Next round",
    what: "Skips the rest of this round of the innermost while, for or loop.",
    how: "A while checks its condition again, a for takes its next value, and a loop starts over. In a while, update the counter before continue, or the loop may never end.",
    example: "let i = 0;\nwhile i < 10 => {\n    i += 1;\n    if i % 2 == 0 => continue;\n    n += i;\n}",
  },
  match: {
    title: "Choice by value",
    what: "Compares a value with several constants and runs the arm that is equal.",
    how: "Works on integers, bools and enums. Only one arm runs, and else runs when none is equal. An arm can list several values, and name an enum's values alone (Red =>). Text(t) => names the data a value carries. You get a warning when an enum's value is left out.",
    example: "match n {\n    0 => n = 1;\n    1, 2 => n = 10;\n    else => n = 0;\n}",
  },
  defer: {
    title: "Run at the end",
    what: "Runs its code when the block it's in ends, however it ends.",
    how: "Several run in reverse order, along with the destroy() of the block's objects. It must be directly inside a block, and can't contain return. A program that ends early, as with exit or a failed check, doesn't run it.",
    example: "let p = malloc(100);\ndefer free(p);",
  },
  return: {
    title: "Leave the function",
    what: "Ends the function and gives its value back to the caller.",
    how: "The value must fit the function's return type; a function without one uses return; alone. Local objects with destroy() are destroyed first, except one being returned.",
    example: "fn largest(a: i32, b: i32): i32 {\n    if a > b => return a;\n    return b;\n}",
  },

  // Expressions
  and: {
    title: "Logical operator",
    what: "True when both sides are true.",
    how: "The right side is evaluated only if the left is true, so the left can guard it. It binds tighter than or.",
    example: "let ok = n > 0 and 100 / n > 5;",
  },
  or: {
    title: "Logical operator",
    what: "True when at least one side is true.",
    how: "The right side is evaluated only if the left is false. and binds tighter: a or b and c is a or (b and c).",
    example: "let outside = n < 0 or n > 9;",
  },
  true: {
    title: "Bool value",
    what: "The bool that means yes. Comparisons that hold give it.",
    how: "It counts as 1 when used as a number.",
    example: "let done: bool = true;",
  },
  false: {
    title: "Bool value",
    what: "The bool that means no. Comparisons that don't hold give it.",
    how: "It counts as 0 when used as a number.",
    example: "let done: bool = false;",
  },
  null: {
    title: "No value",
    what: "&null is a pointer to nothing. As a type, null means no value, and (null) is a pointer to anything.",
    how: "&null fits any pointer type and is false in a condition, so check a pointer before using it. A (null) pointer converts to and from any other pointer, but can't be dereferenced.",
    example: "let p: (i32) = &null;\nif p => @p = 5;",
  },

  // Types
  i8: integer(8, true, "-128 to 127", SMALL, "let a: i8 = 100;"),
  i16: integer(16, true, "-32,768 to 32,767", SMALL, "let a: i16 = 1000;"),
  i32: integer(32, true, "about -2.1 to 2.1 billion", "The type of whole numbers written in code, unless they need more bits. Mixed with an i64, it widens to i64. i32(x) converts a value, keeping the low 32 bits.", "let a: i32 = 42;\nlet b = i32(3.9);   // 3"),
  i64: integer(64, true, "about -9.2 to 9.2 quintillion", "The type of an array's size. i32 values widen to it by themselves. i64(x) converts a value.", "let a: i64 = 5000000000;"),
  u8: integer(8, false, "0 to 255", `A byte, or a character: 'a' and text[0] are u8. ${SMALL}`, "let letter: u8 = 'a';"),
  u16: integer(16, false, "0 to 65,535", SMALL, "let port: u16 = 8080;"),
  u32: integer(32, false, "0 to about 4.2 billion", UNSIGNED, "let a: u32 = 7;"),
  u64: integer(64, false, "0 to about 18.4 quintillion", UNSIGNED, "let a: u64 = 7;"),
  f32: {
    title: "Type",
    what: "A 32-bit number with a fraction, accurate to about 7 digits.",
    how: "Half the memory of an f64. Mixed with an f64, the result is an f64. % and the bitwise operators don't work on it, and it can't be a condition.",
    example: "let half: f32 = f32(0.5);",
  },
  f64: {
    title: "Type",
    what: "A 64-bit number with a fraction, accurate to about 15 digits.",
    how: "The type of numbers written with a point, like 2.5. Integers convert to it by themselves; the other way needs a conversion such as i64(x), which drops the fraction.",
    example: "let x: f64 = 2.5;\nlet whole = i64(x);   // 2",
  },
  bool: {
    title: "Type",
    what: "Either true or false. Comparisons, and, or and ! give one.",
    how: "Used as a number it's 1 or 0. An integer or pointer converts to it by itself: anything but zero is true.",
    example: "let big: bool = n > 100;",
  },
  str: {
    title: "Type",
    what: "Text: a pointer to its first byte, with a zero byte marking the end.",
    how: "text[i] is byte i, a u8, and isn't checked against the end. Assigning a str copies the pointer, not the text. It's the same as a C string, so C functions take it directly.",
    example: "let text: str = \"Hello\";\nlet first: u8 = text[0];",
  },

  // Reserved, unused
  do: reserved("Use loop with a break at the end instead."),
  global: reserved("Variables in <define> are already global."),
};

/** Every word (and block tag) with an explanation. */
export const KEYWORD_HELP: ReadonlyMap<string, KeywordHelp> = new Map(Object.entries(HELP));

export interface KeywordAt {
  from: number;
  to: number;
  word: string;
  help: KeywordHelp;
}

const NOT_CODE = new Set(["String", "InterpolatedString", "StringText", "StringEscape", "FormatSpec", "TestName", "Character", "LineComment", "BlockComment"]);

/** Some keywords are ordinary names except in one place: whether this is it (as in the compiler's Lsp/Keywords.cpp). */
function isKeywordHere(state: EditorState, word: string, from: number, to: number): boolean {
  const after = state.sliceDoc(to, to + 200).trimStart().slice(0, 1);
  const before = state.sliceDoc(Math.max(0, from - 200), from).trimEnd();
  const value = /["'$!@&~\w]/.test(after);
  switch (word) {
    case "test":
      return after === '"';
    case "example":
      return value || after === "(";
    case "defer":
      return value || after === "{";
    case "in":
    case "where":
      return (value || /[([]/.test(after)) && /[\w)\]>]$/.test(before);
    case "operator":
      return /\b(public|private)$/.test(before);
    default:
      return true;
  }
}

/**
 * The keyword or block tag at `pos` (`side`: which side of `pos` is meant when
 * it's at an edge). Goes by the text, not the grammar's keyword nodes, so it
 * also works in code that doesn't parse.
 */
export function keywordAt(state: EditorState, pos: number, side: -1 | 0 | 1 = 0): KeywordAt | null {
  const line = state.doc.lineAt(pos);
  for (const m of line.text.matchAll(/<!?(define|external)>|[A-Za-z_][A-Za-z0-9_]*/g)) {
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (from > pos) break;
    if (to < pos || (to === pos && side > 0) || (from === pos && side < 0)) continue;
    const help = KEYWORD_HELP.get(m[1] ? `<${m[1]}>` : m[0]);
    if (!help) return null;
    if (NOT_CODE.has(syntaxTree(state).resolveInner(from, 1).name)) return null;
    if (!isKeywordHere(state, m[0], from, to)) return null;
    return { from, to, word: m[0], help };
  }
  return null;
}
