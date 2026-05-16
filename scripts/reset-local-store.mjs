import { rm } from "node:fs/promises";

const path = process.env.LOCAL_STORE_PATH ?? ".local/counterparty-store.json";

await rm(path, { force: true });
console.log(`Removed ${path}`);

