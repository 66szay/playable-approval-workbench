"use strict";
// Only use the compiler installed from this verified source tree's package-lock.
const path = require("node:path");
const spec = require("./cocos_runtime.lock.json");
const engine = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
const compiler = path.join(engine, "node_modules", "@cocos", "ccbuild");
if (require(path.join(compiler, "package.json")).version !== spec.ccbuild) {
    throw new Error("Unexpected ccbuild version");
}

async function main() {
    const { buildEngine } = require(compiler);
    const result = await buildEngine({ ...spec.engine.options, engine, out });
    if (result.hasCriticalWarns || result.exports.cc !== "cc.js") {
        throw new Error("Invalid Cocos engine build");
    }
}
main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
