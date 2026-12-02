#!/usr/bin/env node
// SessionStart: kiểm danh tính hạn chế của agent (env trong .claude/settings.local.json).
// Thiếu GH_TOKEN thì gh lặng lẽ dùng token owner trong keyring (sửa được branch protection);
// thiếu KUBECONFIG agent-ro thì kubectl có thể dùng context admin. Stdout của hook vào context agent.
// Luôn in một dòng: không thấy dòng nào nghĩa là hook không chạy (không coi im lặng là ổn).
// shortcut: chỉ kiểm tiền tố github_pat_, không kiểm quyền thật của PAT (cần gọi API ghi để thử).
import { delimiter } from "node:path";
import { pathToFileURL } from "node:url";

export function warnings(env) {
  const out = [];
  if (!/^github_pat_/.test(env.GH_TOKEN ?? ""))
    out.push(
      "GH_TOKEN chưa đặt PAT fine-grained: gh đang dùng token owner (admin). Không merge PR; báo user đặt env.GH_TOKEN trong .claude/settings.local.json (README, mục Dựng từ đầu).",
    );
  const kube = env.KUBECONFIG ?? "";
  // Nhiều file nối bằng dấu phân cách thì kubectl gộp cả context admin: chỉ nhận đúng một file.
  if (kube.includes(delimiter) || !/agent-ro\.kubeconfig$/.test(kube))
    out.push(
      "KUBECONFIG không phải đúng một file agent-ro.kubeconfig: kubectl có thể dùng context admin. Báo user chạy scripts/agent-kubeconfig.sh và đặt env.KUBECONFIG.",
    );
  return out;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const w = warnings(process.env);
  if (w.length) for (const x of w) console.log(`[apply-gate] ${x}`);
  else console.log("[apply-gate] OK: gh dùng PAT của agent, kubectl dùng kubeconfig agent-ro.");
}
