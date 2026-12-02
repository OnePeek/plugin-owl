// Prints the rules hash of a built plug-in folder (default: this repo after a build). One implementation: src/rules.ts.
//   node scripts/rules-hash.mjs [folder]
import { resolve } from "node:path";
import { rulesSha256 } from "../dist/src/rules.js";

console.log(rulesSha256(process.argv[2] ? resolve(process.argv[2]) : undefined));
