// Lezer grammars are compiled on import by @lezer/generator/rollup (see vite.config.ts).
declare module "*.grammar" {
  import type { LRParser } from "@lezer/lr";
  export const parser: LRParser;
}
