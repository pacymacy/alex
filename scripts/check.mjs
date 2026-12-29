import { readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

let count = 0;
for (const root of ["src", "scripts", "test"]) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.m?js$/.test(file)) continue;
    execFileSync(process.execPath, ["--check", join(root, file)], { stdio: "inherit" });
    count++;
  }
}
console.log(`Syntax OK for ${count} files`);
