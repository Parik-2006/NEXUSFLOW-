// Counts explicit `any` keyword nodes (AST) in client source, excluding node_modules/.expo/dist.
const ts = require(require.resolve("typescript", { paths: [process.cwd()] }));
const fs = require("fs"), path = require("path");
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  if (["node_modules", ".expo", "dist", ".git"].includes(e.name)) continue;
  const p = path.join(d, e.name);
  if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) files.push(p);
} })(process.cwd());
let total = 0; const per = {};
for (const f of files) {
  const sf = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let n = 0; (function v(node) { if (node.kind === ts.SyntaxKind.AnyKeyword) n++; ts.forEachChild(node, v); })(sf);
  if (n) per[path.relative(process.cwd(), f)] = n; total += n;
}
console.log("files", files.length, "explicit any", total);
if (process.argv[2] === "--top") console.log(Object.entries(per).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([f, n]) => `${n}\t${f}`).join("\n"));
