import { cpSync } from "node:fs";
cpSync("src/server/geodata", "dist/server/server/geodata", { recursive: true });
