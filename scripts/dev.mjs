import { spawn, execFileSync } from "node:child_process";
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
execFileSync("go", ["build", "-o", "paperdrop", "."], { stdio: "inherit" });
const i = process.argv.indexOf("--port");
const child = spawn("./paperdrop", [], {
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: i > 0 ? process.argv[i + 1] : process.env.PORT || "5173",
  },
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 1));
