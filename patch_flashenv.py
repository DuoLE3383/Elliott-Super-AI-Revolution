#!/usr/bin/env python3
# patch_flashenv.py - standalone server chdir() vao .next/standalone nen chi doc
# .next/standalone/.env, KHONG doc .env goc runtime -> moi FLASH_* them vao
# .env sau build deu chet. Fix ben vung: postbuild tu copy .env vao standalone
# sau moi build. Idempotent (marker "copied .env"), backup .bak_flashenv.
import os, shutil, sys

P = os.path.join("scripts", "tools", "postbuild.mjs")

ANCHOR = 'const maps = stripMaps(STANDALONE) + stripMaps(path.join(ROOT, ".next", "static"));'
NEW = '''// ENV COPY - standalone server.js goi process.chdir(__dirname) nen runtime cwd
// la .next/standalone; @next/env chi load .env tu do, khong doc .env goc.
// Khong copy thi moi bien moi them vao .env sau build deu bi bo qua.
const ENV_SRC = path.join(ROOT, ".env");
const ENV_DST = path.join(STANDALONE, ".env");
if (existsSync(ENV_SRC)) {
  cpSync(ENV_SRC, ENV_DST);
  console.log("[postbuild] copied .env -> .next/standalone/.env (runtime env cua standalone server)");
}

const maps = stripMaps(STANDALONE) + stripMaps(path.join(ROOT, ".next", "static"));'''

def main():
    if not os.path.exists(P):
        print(f"KHONG THAY FILE: {P}"); sys.exit(1)
    src = open(P, encoding="utf-8").read()
    if "copied .env" in src:
        print("da patch (flashenv) - bo qua."); return
    n = src.count(ANCHOR)
    if n != 1:
        print(f"  [anchor fail] grep -nF 'stripMaps(STANDALONE)' {P} (x{n})"); sys.exit(2)
    bak = P + ".bak_flashenv"
    if not os.path.exists(bak):
        shutil.copy2(P, bak); print(f"  backup: {bak}")
    open(P, "w", encoding="utf-8").write(src.replace(ANCHOR, NEW))
    print(f"+ sua {P} (postbuild tu copy .env vao standalone)")
    print("  build lai mot lan de co .env trong standalone: npm run build")

if __name__ == "__main__":
    main()
