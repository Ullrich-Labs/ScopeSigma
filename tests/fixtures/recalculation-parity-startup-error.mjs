import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "dotenv/config") throw new Error("startup");
    return nextResolve(specifier, context);
  },
});
