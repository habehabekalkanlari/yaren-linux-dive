// İzole test koşusu: gerçek ~/.local/share/yaren-linux-dive dizinine dokunulmaz.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.YAREN_DATA_DIR) {
  process.env.YAREN_DATA_DIR = mkdtempSync(join(tmpdir(), "yaren-unit-data-"));
}
if (!process.env.YAREN_WORKTREE_ROOT) {
  process.env.YAREN_WORKTREE_ROOT = mkdtempSync(join(tmpdir(), "yaren-unit-wt-"));
}
